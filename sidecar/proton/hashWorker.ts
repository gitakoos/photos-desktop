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

// One export file's SHA-1, read and hashed away from the sidecar's event loop.
// The pool sends one path at a time to each thread and gets only the digest back.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { parentPort } from "node:worker_threads";

type Request = { id: number; path: string };
type Answer =
  | { id: number; ok: true; digest: string }
  | { id: number; ok: false; error: { name: string; message: string; code?: string } };

if (!parentPort) throw new Error("hashWorker runs only as a worker thread");
const port = parentPort;

// A worker's stdout is forwarded to the sidecar's, which carries only JSON-RPC answers.
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;

async function sha1(path: string): Promise<string> {
  const hash = createHash("sha1");
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) hash.update(chunk);
  return hash.digest("hex");
}

port.on("message", (request: Request) => {
  void sha1(request.path).then(
    (digest): void => port.postMessage({ id: request.id, ok: true, digest } satisfies Answer),
    (e: unknown): void => {
      const err = e as NodeJS.ErrnoException | undefined;
      port.postMessage(
        {
          id: request.id,
          ok: false,
          error: { name: err?.name ?? "Error", message: String(err?.message ?? e), code: err?.code },
        } satisfies Answer,
      );
    },
  );
});
