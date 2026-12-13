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

import { checkServerIdentity, type PeerCertificate } from "node:tls";
import { createHash, X509Certificate } from "node:crypto";
import { Agent, setGlobalDispatcher } from "undici";
import { diag } from "./diag.ts";

/** SHA-256 SPKI pins of Proton's API keys, current, hot and cold backup, the set the Android app pins. */
export const PROTON_SPKI_PINS: readonly string[] = [
  "drtmcR2kFkM8qJClsuWgUzxgBkePfRCkRpqUesyDmeE=",
  "YRGlaY0jyJ4Jw2/4M8FIftwbDIQfh8Sdro96CeEel54=",
  "AfMENBVvOS8MnISprtvyPsjKlPooqh8nMB/pvCrpJpw=",
  "CT56BhOTmj5ZIPgb/xD5mH8rY3BLo/MlhP7oPyJUEDo=",
  "35Dx28/uzN3LeltkCBQ8RHK0tlNSa2kCpCRGNp34Gxc=",
  "qYIukVc63DEITct8sFT7ebIq5qsWmuscaIKeJx+5J5A=",
];

export const PIN_MISMATCH = "ERR_PROTON_PIN_MISMATCH";

export function isPinnedHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  return name === "proton.me" || name.endsWith(".proton.me");
}

// Node's `pubkey` is the whole SPKI only for RSA keys, so the key is read from the raw certificate when there is one.
export function spkiPinOf(cert: PeerCertificate): string | null {
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("base64");
  if (cert.raw?.length) {
    try {
      return sha(new X509Certificate(cert.raw).publicKey.export({ type: "spki", format: "der" }));
    } catch {
      return null;
    }
  }
  return cert.pubkey ? sha(cert.pubkey) : null;
}

// Only the leaf key: the rest of the chain Node passes is what the server sent, unverified.
export function checkProtonServer(
  host: string,
  cert: PeerCertificate,
  pins: readonly string[] = PROTON_SPKI_PINS,
): Error | undefined {
  const standard = checkServerIdentity(host, cert);
  if (standard || !isPinnedHost(host)) return standard;
  const pin = spkiPinOf(cert);
  if (pin && pins.includes(pin)) return undefined;
  diag.log("drive", "tls_pin_refused", { host, key: pin ? Buffer.from(pin, "base64").toString("hex").slice(0, 16) : "none" });
  return Object.assign(new Error(`refused ${host}: its certificate key is not one of Proton's pinned keys`), {
    code: PIN_MISMATCH,
  });
}

export const PINNED_CONNECT = { checkServerIdentity: (host: string, cert: PeerCertificate) => checkProtonServer(host, cert) };

export function pinnedAgent(options: Omit<Agent.Options, "connect"> = {}): Agent {
  return new Agent({ ...options, connect: PINNED_CONNECT });
}

/** Every fetch of this thread that names no dispatcher of its own goes through the pins. */
export function pinEveryFetch(): void {
  setGlobalDispatcher(pinnedAgent());
}
