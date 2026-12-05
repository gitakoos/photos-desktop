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

import { useCallback, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { NameDialog } from "../components/AlbumDialogs";
import { Confirm } from "../components/Confirm";
import { ContextMenu, type MenuAction } from "../components/ContextMenu";
import { MoveCopyDialog } from "../components/MoveCopyDialog";
import { TooltipLayer } from "../components/Tooltip";
import { AppsIcon, CheckIcon, ComputerIcon, ContentCopyIcon, DeleteForeverIcon, ListIcon, NewFolderIcon, OpenInNewIcon, FolderOpenIcon, PencilIcon } from "../components/icons";
import { useComputerSync } from "../hooks/useComputerSync";
import { computerName, computersApi, kindLabel, sameNamedComputer, thisPcFirst, type DeviceEntry } from "../lib/computers";
import { errorKey } from "../lib/myFiles";
import { myFilesApi } from "../lib/myFilesApi";
import { fromKeyboard, menuPoint } from "../lib/contextTarget";
import { formatDate } from "../lib/format";
import { useT, useTn } from "../lib/i18n";
import { isMac, isWindows } from "../lib/platform";
import type { AlbumLayout } from "../lib/albumView";
import "../styles/MyFiles.css";
import "../styles/Computers.css";

const SKELETON_ITEMS = [0, 1, 2, 3];

/** The account's computers as My files shows folders, this one first and marked; one opened shows its folders in My files. */
export function Computers({
  reloadKey,
  layout,
  onLayout,
  onOpen,
  onToast,
}: {
  reloadKey: number;
  layout: AlbumLayout;
  onLayout: (layout: AlbumLayout) => void;
  onOpen: (device: DeviceEntry) => void;
  onToast: (text: string) => void;
}) {
  const t = useT();
  const tn = useTn();
  const tipRoot = useRef<HTMLDivElement>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; device: DeviceEntry } | null>(null);
  const sync = useComputerSync({
    enabled: true,
    reloadKey,
    onAdded: () => thisPc && onOpen(thisPc),
  });
  const { overview } = sync;
  const thisPc = overview?.thisPc ?? null;
  const devices = overview ? thisPcFirst(overview.devices, thisPc) : [];
  const loading = !overview && !sync.failed;
  const mine = (d: DeviceEntry) => d.uid === thisPc?.uid;
  const ownKind: DeviceEntry["kind"] = isWindows ? "windows" : isMac ? "macos" : "linux";
  const [renaming, setRenaming] = useState<DeviceEntry | null>(null);
  const [removing, setRemoving] = useState<DeviceEntry | null>(null);
  const [copying, setCopying] = useState<DeviceEntry | null>(null);
  const [claiming, setClaiming] = useState<DeviceEntry | null>(null);
  const [working, setWorking] = useState(false);

  const act = async (work: () => Promise<string | null>) => {
    setWorking(true);
    try {
      const said = await work();
      if (said) onToast(said);
      sync.retry();
    } catch (e) {
      onToast(t(errorKey(e)));
    } finally {
      setWorking(false);
    }
  };
  const rename = (d: DeviceEntry, name: string) =>
    act(async () => {
      await computersApi.renameDevice(d.uid, name);
      setRenaming(null);
      return null;
    });
  const remove = (d: DeviceEntry, copyFirst: boolean) => {
    setRemoving(null);
    onToast(t(copyFirst ? "computers.removingDeviceCopy" : "computers.removingDevice", { name: computerName(d, t) }));
    void act(async () => {
      const done = await computersApi.removeDevice(d.uid, copyFirst);
      return done.copiedInto ? t("computers.removedDeviceCopied", { name: computerName(d, t), folder: done.copiedInto }) : t("computers.removedDevice", { name: computerName(d, t) });
    });
  };
  const useAsThisPc = (d: DeviceEntry) =>
    act(async () => {
      setClaiming(null);
      await computersApi.useAsThisPc(d.uid);
      return null;
    });
  const addThisPc = () => {
    const same = overview ? sameNamedComputer(overview.devices, overview.pcName, ownKind) : null;
    if (same) setClaiming(same);
    else void sync.addThisPc();
  };
  const loadPickerFolders = useCallback(
    async (parentUid?: string) => (await myFilesApi.folderTree(parentUid)).folders.map((f) => ({ ...f, hasChildren: f.hasChildren ?? true })),
    [],
  );

  const synced = (d: DeviceEntry) => (d.lastSyncMs ? t("computers.lastSynced", { when: formatDate(d.lastSyncMs) }) : t("computers.neverSynced"));

  const menuActions = (d: DeviceEntry): MenuAction[] => [
    { key: "open", label: t("myFilesView.open"), icon: <OpenInNewIcon size={17} />, onSelect: () => onOpen(d) },
    ...(mine(d)
      ? [
          { key: "add", label: t("computers.addFolder"), icon: <NewFolderIcon size={17} />, separator: true, onSelect: () => void sync.pickFolder() },
          { key: "synced", label: t("computers.syncedFolders"), icon: <FolderOpenIcon size={17} />, onSelect: () => onOpen(d) },
        ]
      : []),
    { key: "copyTo", label: t("myFilesPanes.copyTo"), icon: <ContentCopyIcon size={17} />, separator: true, onSelect: () => setCopying(d) },
    ...(overview && !thisPc && d.kind === ownKind
      ? [{ key: "thisPc", label: t(isWindows ? "computers.useAsThisPc" : "computers.useAsThisPcLinux"), icon: <CheckIcon size={17} />, onSelect: () => void useAsThisPc(d) }]
      : []),
    { key: "rename", label: t("myFilesView.rename"), icon: <PencilIcon size={17} />, separator: true, onSelect: () => setRenaming(d) },
    { key: "remove", label: t("computers.removeDevice"), icon: <DeleteForeverIcon size={17} />, danger: true, onSelect: () => setRemoving(d) },
  ];

  const itemProps = (d: DeviceEntry) => ({
    "data-tip": synced(d),
    "aria-selected": marked === d.uid,
    onClick: (e: ReactMouseEvent) => {
      e.stopPropagation();
      setMarked(d.uid);
    },
    onDoubleClick: (e: ReactMouseEvent) => {
      e.stopPropagation();
      onOpen(d);
    },
    onKeyDown: (e: ReactKeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        onOpen(d);
      }
    },
    onContextMenu: (e: ReactMouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setMarked(d.uid);
      const at = fromKeyboard(e) ? menuPoint(e, e.currentTarget.getBoundingClientRect()) : { x: e.clientX, y: e.clientY };
      setMenu({ ...at, device: d });
    },
  });
  const stateOf = (d: DeviceEntry) => `${marked === d.uid ? " hl" : ""}${menu?.device.uid === d.uid ? " ctx" : ""}`;
  const hereMark = (inline: boolean) => <span className={`cmp-here${inline ? " inline" : ""}`}>{t(isWindows ? "computers.thisPc" : "computers.thisPcLinux")}</span>;

  return (
    <div className="mfv-page" ref={tipRoot}>
      <TooltipLayer within={tipRoot} />
      <div className="g-topbar">
        <div className="g-pagehead">
          <nav className="mfv-crumbs" aria-label={t("computers.title")}>
            <span className="mfv-crumbpart">
              <h1 className="g-pagetitle">{t("computers.title")}</h1>
            </span>
          </nav>
          <span className="g-pagesub">{overview ? tn("myFilesView.selectedCount", devices.length) : "\u00a0"}</span>
        </div>
        <div className="g-spacer" data-tauri-drag-region="" />
        <div className="g-tools">
          <div className="mfv-seg" role="group">
            <button
              className={layout === "grid" ? "on" : ""}
              aria-pressed={layout === "grid"}
              title={t("myFilesView.grid")}
              aria-label={t("myFilesView.grid")}
              onClick={() => onLayout("grid")}
            >
              <AppsIcon size={16} />
            </button>
            <button
              className={layout === "list" ? "on" : ""}
              aria-pressed={layout === "list"}
              title={t("myFilesView.list")}
              aria-label={t("myFilesView.list")}
              onClick={() => onLayout("list")}
            >
              <ListIcon size={16} />
            </button>
          </div>
          {overview && !thisPc && (
            <button className="mfv-btn" onClick={addThisPc} disabled={sync.busy || working} title={overview.pcName}>
              <ComputerIcon size={16} />
              <span>{t(isWindows ? "computers.addThisPc" : "computers.addThisPcLinux")}</span>
            </button>
          )}
        </div>
      </div>
      <div className="g-scroll mfv-scroll" onClick={() => setMarked(null)}>
        {sync.error && (
          <p className="cmp-error" role="alert">
            {sync.error}
          </p>
        )}
        {sync.banners}
        {sync.failed && (
          <div className="g-empty">
            <p className="g-empty-title">{t("computers.loadFailed")}</p>
            <button className="mfv-btn" onClick={sync.retry}>
              {t("myFilesView.retry")}
            </button>
          </div>
        )}
        {overview && devices.length === 0 && (
          <div className="g-empty">
            <p className="g-empty-title">{t("computers.emptyTitle")}</p>
            <p className="g-empty-sub">{t("computers.emptySub")}</p>
          </div>
        )}
        {(devices.length > 0 || loading) && layout === "grid" && (
          <div className="g-grid mfv-cards">
            {devices.map((d) => (
              <div key={d.uid} role="button" tabIndex={0} className={`g-cell mfv-card${stateOf(d)}`} {...itemProps(d)}>
                <div className="mfv-art">
                  <span className="mfv-ico">
                    <ComputerIcon size={56} />
                  </span>
                </div>
                <div className="mfv-cardname">
                  <span className="mfv-cardname-start">{computerName(d, t)}</span>
                </div>
                {mine(d) && hereMark(false)}
              </div>
            ))}
            {loading &&
              SKELETON_ITEMS.map((i) => (
                <div className="g-cell mfv-card mfv-skel" key={i} aria-hidden>
                  <div className="mfv-art">
                    <span className="g-skel mfv-skelart" />
                  </div>
                  <div className="mfv-cardname">
                    <span className="g-skel mfv-skelline" />
                  </div>
                </div>
              ))}
          </div>
        )}
        {(devices.length > 0 || loading) && layout === "list" && (
          <div className="mfv-list cmp-list" role="grid">
            <div className="mfv-row head" role="row">
              <span className="mfv-col">{t("myFilesView.sortName")}</span>
              <span className="mfv-col">{t("computers.colSynced")}</span>
              <span className="mfv-col">{t("myFilesView.sortType")}</span>
            </div>
            {devices.map((d) => (
              <div key={d.uid} role="row" tabIndex={0} className={`mfv-row${stateOf(d)}`} {...itemProps(d)}>
                <span className="mfv-cell nm">
                  <span className="mfv-th">
                    <span className="mfv-ico">
                      <ComputerIcon size={18} />
                    </span>
                  </span>
                  <span className="mfv-name">{computerName(d, t)}</span>
                  {mine(d) && hereMark(true)}
                </span>
                <span className="mfv-cell">{d.lastSyncMs ? formatDate(d.lastSyncMs) : "\u2014"}</span>
                <span className="mfv-cell">{t(kindLabel(d.kind))}</span>
              </div>
            ))}
            {loading &&
              SKELETON_ITEMS.map((i) => (
                <div className="mfv-row mfv-skel" key={i} aria-hidden>
                  <span className="mfv-cell nm">
                    <span className="mfv-th">
                      <span className="g-skel mfv-skelth" />
                    </span>
                    <span className="g-skel mfv-skelline" />
                  </span>
                  <span className="mfv-cell">
                    <span className="g-skel mfv-skelline short" />
                  </span>
                  <span className="mfv-cell">
                    <span className="g-skel mfv-skelline short" />
                  </span>
                </div>
              ))}
          </div>
        )}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} actions={menuActions(menu.device)} onClose={() => setMenu(null)} />}
      {sync.dialogs}
      {renaming && (
        <NameDialog
          title={t("computers.renameTitle")}
          confirmLabel={t("myFilesView.rename")}
          initial={renaming.name}
          busy={working}
          onConfirm={(name) => void rename(renaming, name)}
          onCancel={() => setRenaming(null)}
        />
      )}
      {removing && (
        <Confirm
          title={t("computers.removeDeviceTitle", { name: computerName(removing, t) })}
          message={t("computers.removeDeviceMessage")}
          confirmLabel={t("computers.removeDeviceConfirm")}
          danger
          irreversible
          altLabel={t("computers.removeDeviceCopyFirst")}
          onAlt={() => remove(removing, true)}
          onConfirm={() => remove(removing, false)}
          onCancel={() => setRemoving(null)}
        />
      )}
      {claiming && (
        <Confirm
          title={t(isWindows ? "computers.claimTitle" : "computers.claimTitleLinux", { name: computerName(claiming, t) })}
          message={t(isWindows ? "computers.claimMessage" : "computers.claimMessageLinux")}
          confirmLabel={t("computers.claimUse")}
          altLabel={t("computers.claimNew")}
          onAlt={() => {
            setClaiming(null);
            void sync.addThisPc();
          }}
          onConfirm={() => void useAsThisPc(claiming)}
          onCancel={() => setClaiming(null)}
        />
      )}
      {copying && (
        <MoveCopyDialog
          t={t}
          tn={tn}
          mode="copy"
          count={1}
          itemName={computerName(copying, t)}
          limits={{ blocked: new Set<string>() }}
          loadFolders={loadPickerFolders}
          createFolder={(parentUid, name) => myFilesApi.createFolder(parentUid, name)}
          onConfirm={async ({ uid }) => {
            await computersApi.copyToMyFiles(copying.uid, uid);
            onToast(t("computers.copyStarted", { name: computerName(copying, t) }));
            setCopying(null);
          }}
          onCancel={() => setCopying(null)}
        />
      )}
    </div>
  );
}
