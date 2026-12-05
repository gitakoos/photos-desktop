/*
 * Photos for Proton
 * Copyright (C) 2026 Akoos <https://akoos.eu>
 *
 * Source:  https://github.com/gitakoos/photos-desktop
 * Website: https://www.photosforproton.eu
 *
 * This file is part of Photos for Proton.
 *
 * Photos for Proton is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3 as
 * published by the Free Software Foundation.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

// Move to and Copy to inside My files: files and folders taken into another folder of My files,
// one at a time, with a result for each. The app's own `Photos for Proton` folder is never a
// source, never a target, and nothing goes into or comes out of it. An item someone else shares
// moves only inside that share, by a role that allows it, and copies out to anyone who reads it.

import { NodeType } from "@protontech/drive-sdk";

import { APP_FOLDER } from "./driveData.ts";
import { BUSY, isSameName, NAME_TAKEN, NOT_FOUND, PROTECTED, type MyFilesTransferStatus } from "./myFilesBrowse.ts";
import type { KeptListings } from "./myFilesKept.ts";
import { maySharedWrite, READ_ONLY, type SharedRole } from "./myFilesShared.ts";
import { nodeName } from "./nodes.ts";
import { SDK_STALL_MS, withStallGuard } from "./stallGuard.ts";

/** A folder chosen as the target of itself or of a folder inside it. */
export const INTO_ITSELF = "INTO_ITSELF";
/** An item not taken because the job was stopped before it. */
export const CANCELLED = "CANCELLED";

export type MyFilesMoveResult =
  | {
      uid: string;
      ok: true;
      /** The copy's uid; a move keeps the item's own. */
      newUid?: string;
      /** The name it has in the target, when a copy got a free one. */
      name?: string;
      /** Already in the target, so nothing was done. */
      unchanged?: true;
      /** Inside another chosen folder, so it went along with that one. */
      withFolder?: true;
    }
  | { uid: string; ok: false; error: string };

export type MyFilesMoveStatus = MyFilesTransferStatus & {
  op: "move" | "copy" | null;
  targetUid: string | null;
  /** One per chosen item, in the order they were given, once it is done. */
  results: MyFilesMoveResult[];
  /** The folders whose listings the job changed: the sources' parents and the target. */
  touched: string[];
};

export type MyFilesFolder = { uid: string; name: string; hasChildren?: boolean };
export type MyFilesFolderLevel = { parentUid: string; folders: MyFilesFolder[] };

export type MyFilesMoverDeps = {
  /** For a node someone else shares: the nodes from the item shared down to it and the role there; null for one of My files. */
  sharedChain?: (uid: string) => Promise<{ nodes: any[]; role: SharedRole } | null>;
  /** Told the folders whose listings the job changed, once it ends. */
  invalidate?: (folderUids: string[]) => void;
  /** The folders as last read on disk; a moved item leaves them. */
  kept?: Pick<KeptListings, "remove">;
  log?: (line: string) => void;
  /** Whether a folder is the top of one of the account's computers, whose items go out only as copies. */
  isDeviceRoot?: (uid: string) => Promise<boolean>;
  /** How many items go at once; MOVE_PARALLEL when left out. */
  parallel?: number;
};

const DEEPEST = 256;
/** Above this many folders on one level the picker learns whether each holds folders when it opens it. */
const HINT_MAX = 100;
const HINT_AHEAD = 8;

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

const idle = (): MyFilesMoveStatus => ({
  running: false,
  total: 0,
  done: 0,
  failed: 0,
  bytesTotal: 0,
  bytesDone: 0,
  cancelled: false,
  op: null,
  targetUid: null,
  results: [],
  touched: [],
});

/** How many items are moved or copied at once: each is its own request, so a few side by side cut the wait without crowding the server. */
const MOVE_PARALLEL = 4;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Places = { rootUid: string; appUid: string | null };

/** The nodes down to an item, and for one someone else shares, the item shared and the role there. */
type Chain = { nodes: any[]; share: { topUid: string; role: SharedRole } | null; device?: true };

/** Whether an item may move from where `source` is into `target`: inside My files, or inside one share by a role that allows it. */
function movesBetween(source: Chain, target: Chain): boolean {
  if (!source.share || !target.share) return !source.share && !target.share;
  return source.share.topUid === target.share.topUid && maySharedWrite(source.share.role, "place", source.nodes.length === 1);
}

export class MyFilesMover {
  private status = idle();
  private abort: AbortController | null = null;
  private job: Promise<void> = Promise.resolve();

  constructor(
    readonly client: any,
    private readonly deps: MyFilesMoverDeps = {},
  ) {}

  moveStatus(): MyFilesMoveStatus {
    return { ...this.status, results: [...this.status.results], touched: [...this.status.touched] };
  }

  cancelMove(): void {
    if (!this.status.running) return;
    this.status.cancelled = true;
    this.abort?.abort();
  }

  /** Resolves when the running job, if any, has ended. */
  settled(): Promise<void> {
    return this.job;
  }

  /** Moves the items into `targetUid`, the root when empty; returns once the target is checked, `moveStatus` follows it. */
  moveItems(args: { uids: string[]; targetUid?: string }): Promise<{ started: true }> {
    return this.start("move", args);
  }

  /** Copies the items into `targetUid` under a name the target has free; polled as `moveItems`. */
  copyItems(args: { uids: string[]; targetUid?: string }): Promise<{ started: true }> {
    return this.start("copy", args);
  }

  /** The folders straight inside `parentUid`, the root when empty, by name; the app's own folder left out. */
  async folderTree(args: { parentUid?: string } = {}, signal?: AbortSignal): Promise<MyFilesFolderLevel> {
    const places = await this.places(signal);
    const parentUid = args.parentUid || places.rootUid;
    const chain = (await this.chain(parentUid, places)).nodes;
    if (chain[chain.length - 1]?.type !== "folder") throw new Error(NOT_FOUND);
    const folders = await this.childFolders(parentUid, places, signal);
    if (folders.length <= HINT_MAX) {
      for (let i = 0; i < folders.length; i += HINT_AHEAD) {
        const batch = folders.slice(i, i + HINT_AHEAD);
        const hints = await Promise.all(batch.map((f) => this.holdsFolders(f.uid, signal)));
        batch.forEach((f, j) => (f.hasChildren = hints[j]));
      }
    }
    return { parentUid, folders };
  }

  private async start(op: "move" | "copy", args: { uids: string[]; targetUid?: string }): Promise<{ started: true }> {
    if (this.status.running) throw new Error(BUSY);
    const uids = [...new Set((args.uids ?? []).filter((u) => typeof u === "string" && u))];
    const places = await this.places();
    const targetUid = args.targetUid || places.rootUid;
    const target = await this.chain(targetUid, places);
    if (target.nodes[target.nodes.length - 1]?.type !== "folder") throw new Error(NOT_FOUND);
    if (target.share && !maySharedWrite(target.share.role, "into", target.nodes.length === 1)) throw new Error(READ_ONLY);
    if (this.status.running) throw new Error(BUSY);
    const controller = new AbortController();
    this.abort = controller;
    this.status = { ...idle(), running: true, op, targetUid, total: uids.length };
    const status = this.status;
    this.job = (async () => {
      try {
        await this.run(op, uids, targetUid, target, places, status, controller.signal);
      } catch (e) {
        const error = controller.signal.aborted ? CANCELLED : message(e);
        for (const uid of uids.slice(status.results.length)) status.results.push({ uid, ok: false, error });
        if (error !== CANCELLED) status.failed = status.total - status.done;
      } finally {
        status.running = false;
        if (this.abort === controller) this.abort = null;
        try {
          this.deps.invalidate?.([...status.touched]);
        } catch {
          /* a listing left as it was is read again once it goes stale */
        }
        this.deps.log?.(`[myfiles] ${op} done: ${status.done}/${status.total}, failed ${status.failed}\n`);
      }
    })();
    return { started: true };
  }

  private async run(
    op: "move" | "copy",
    uids: string[],
    targetUid: string,
    target: Chain,
    places: Places,
    status: MyFilesMoveStatus,
    signal: AbortSignal,
  ): Promise<void> {
    const touched = new Set<string>([targetUid]);
    const chosen = new Set(uids);
    const moved: string[] = [];
    const slots: (MyFilesMoveResult | undefined)[] = new Array(uids.length);
    const along: { at: number; uid: string; folderUid: string }[] = [];
    const count = (result: MyFilesMoveResult) => {
      if (result.ok) status.done++;
      else status.failed++;
    };
    let next = 0;
    const worker = async () => {
      while (next < uids.length) {
        const at = next++;
        const uid = uids[at];
        if (signal.aborted) {
          slots[at] = { uid, ok: false, error: CANCELLED };
          continue;
        }
        const result = await this.one(op, uid, targetUid, target, chosen, places, touched, signal);
        if ("folderUid" in result) {
          along.push({ at, ...result });
          slots[at] = { uid, ok: false, error: CANCELLED };
          continue;
        }
        if (!result.ok && signal.aborted) {
          slots[at] = { uid, ok: false, error: CANCELLED };
          continue;
        }
        slots[at] = result;
        count(result);
        if (op === "move" && result.ok && !result.unchanged) moved.push(uid);
      }
    };
    let failure: unknown = null;
    try {
      await Promise.all(Array.from({ length: Math.min(Math.max(1, this.deps.parallel ?? MOVE_PARALLEL), uids.length) }, worker));
      // An item inside another chosen folder ends as that folder did.
      for (const item of along) {
        const folder = slots.find((r) => r?.uid === item.folderUid);
        if (!folder || (!folder.ok && folder.error === CANCELLED)) continue;
        const result: MyFilesMoveResult = folder.ok ? { uid: item.uid, ok: true, withFolder: true } : { uid: item.uid, ok: false, error: folder.error };
        slots[item.at] = result;
        count(result);
      }
    } catch (e) {
      failure = e;
    } finally {
      const unfinished = signal.aborted || failure === null ? CANCELLED : message(failure);
      status.results = slots.map((r, i) => r ?? { uid: uids[i], ok: false, error: unfinished });
      status.touched = [...touched];
      try {
        if (moved.length > 0) this.deps.kept?.remove(moved);
      } catch {
        /* the kept copy is replaced at the next read of those folders */
      }
    }
    if (failure !== null) throw failure;
  }

  private async one(
    op: "move" | "copy",
    uid: string,
    targetUid: string,
    target: Chain,
    chosen: Set<string>,
    places: Places,
    touched: Set<string>,
    signal: AbortSignal,
  ): Promise<MyFilesMoveResult | { uid: string; folderUid: string }> {
    let source: Chain;
    try {
      source = await this.chain(uid, places, op === "copy");
    } catch (e) {
      return { uid, ok: false, error: message(e) };
    }
    const chain = source.nodes;
    // The root of My files never goes anywhere; an item shared with the account goes out only as a copy.
    if (chain.length < 2 && !(source.share && op === "copy")) return { uid, ok: false, error: source.share ? READ_ONLY : PROTECTED };
    const folder = chain.slice(source.share ? 0 : 1, -1).find((n) => chosen.has(n.uid));
    if (folder) return { uid, folderUid: folder.uid as string };
    if (target.nodes.some((n) => n.uid === uid)) return { uid, ok: false, error: INTO_ITSELF };
    const node = chain[chain.length - 1];
    const name = nodeName(node) || "";
    const atRoot = targetUid === places.rootUid;
    if (op === "move") {
      if (!movesBetween(source, target)) return { uid, ok: false, error: READ_ONLY };
      const parentUid = chain[chain.length - 2].uid as string;
      if (parentUid === targetUid) return { uid, ok: true, unchanged: true };
      if (atRoot && name === APP_FOLDER) return { uid, ok: false, error: PROTECTED };
      touched.add(parentUid);
      try {
        await this.single(this.client.moveNodes([uid], targetUid, signal), "moveNodes(my files)");
        return { uid, ok: true };
      } catch (e) {
        return { uid, ok: false, error: isSameName(e) ? NAME_TAKEN : message(e) };
      }
    }
    const type = node.type === "folder" ? NodeType.Folder : NodeType.File;
    for (let attempt = 0; ; attempt++) {
      try {
        let free: string = await this.client.getAvailableName(targetUid, name, type);
        if (atRoot && free === APP_FOLDER) free = await this.client.getAvailableName(targetUid, `${APP_FOLDER} (2)`, type);
        if (atRoot && free === APP_FOLDER) return { uid, ok: false, error: PROTECTED };
        const done = await this.single(this.client.copyNodes([{ uid, name: free }], targetUid, signal), "copyNodes(my files)");
        return { uid, ok: true, newUid: String(done.newUid), ...(free !== name ? { name: free } : {}) };
      } catch (e) {
        // Another device took the free name between asking and copying: ask once more.
        if (isSameName(e) && attempt === 0 && !signal.aborted) continue;
        return { uid, ok: false, error: isSameName(e) ? NAME_TAKEN : message(e) };
      }
    }
  }

  /** The one result of a one-item SDK call, thrown when it failed. */
  private async single(results: AsyncIterable<any>, what: string): Promise<any> {
    let out: any = null;
    for await (const r of withStallGuard(results, SDK_STALL_MS, what)) out = r;
    if (!out) throw new Error(NOT_FOUND);
    if (!out.ok) throw out.error ?? new Error(NOT_FOUND);
    return out;
  }

  /** The root of My files and the app's folder in it, read afresh. */
  private async places(signal?: AbortSignal): Promise<Places> {
    const rootUid = (await this.client.getMyFilesRootFolder()).uid as string;
    let appUid: string | null = null;
    for await (const node of withStallGuard(
      this.client.iterateFolderChildren(rootUid, { type: NodeType.Folder }, signal),
      SDK_STALL_MS,
      "iterateFolderChildren(my files root)",
    )) {
      const n = node as any;
      if (n && !n.trashTime && n.type === "folder" && nodeName(n) === APP_FOLDER) {
        appUid = n.uid;
        break;
      }
    }
    return { rootUid, appUid };
  }

  /** The nodes down to `uid`, from the root of My files or from the item someone else shares with the account. */
  private async chain(uid: string, places: Places, fromDevice = false): Promise<Chain> {
    const shared = this.deps.sharedChain ? await this.deps.sharedChain(uid) : null;
    if (shared) return { nodes: shared.nodes, share: { topUid: String(shared.nodes[0]?.uid), role: shared.role } };
    return this.lineage(uid, places, fromDevice);
  }

  /** The nodes from the root down to `uid`: NOT_FOUND for one gone or in the trash, PROTECTED outside My files or in the app's folder. */
  private async lineage(uid: string, places: Places, fromDevice: boolean): Promise<Chain> {
    const out: any[] = [];
    let at: string | undefined = uid;
    while (at && out.length < DEEPEST) {
      const node: any = await this.client.getNode(at).catch(() => null);
      if (!node || node.trashTime) throw new Error(NOT_FOUND);
      out.unshift(node);
      if (node.uid === places.rootUid) break;
      at = node.parentUid;
    }
    if (fromDevice && out.length > 1 && out[0]?.uid !== places.rootUid && !out[0]?.parentUid && (await this.deps.isDeviceRoot?.(String(out[0].uid)))) {
      return { nodes: out, share: null, device: true };
    }
    if (out[0]?.uid !== places.rootUid || (places.appUid && out.some((n) => n.uid === places.appUid))) throw new Error(PROTECTED);
    return { nodes: out, share: null };
  }

  private async childFolders(parentUid: string, places: Places, signal?: AbortSignal): Promise<MyFilesFolder[]> {
    const out: MyFilesFolder[] = [];
    for await (const node of withStallGuard(
      this.client.iterateFolderChildren(parentUid, { type: NodeType.Folder }, signal),
      SDK_STALL_MS,
      "iterateFolderChildren(my files folders)",
    )) {
      const n = node as any;
      if (!n || n.trashTime || n.type !== "folder" || typeof n.uid !== "string") continue;
      if (n.uid === places.appUid) continue;
      out.push({ uid: n.uid, name: nodeName(n) || "Unnamed" });
    }
    return out.sort((a, b) => collator.compare(a.name, b.name));
  }

  /** Whether a folder holds another folder; true when that could not be read, so the picker still lets it open. */
  private async holdsFolders(uid: string, signal?: AbortSignal): Promise<boolean> {
    try {
      const uids = this.client.iterateFolderChildrenNodeUids(uid, { type: NodeType.Folder }, signal);
      for await (const _ of withStallGuard(uids, SDK_STALL_MS, "iterateFolderChildrenNodeUids(my files)")) return true;
      return false;
    } catch {
      return true;
    }
  }
}
