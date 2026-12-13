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

import type { PeerCertificate } from "node:tls";
import { describe, expect, it } from "vitest";
import { PIN_MISMATCH, PROTON_SPKI_PINS, checkProtonServer, isPinnedHost, spkiPinOf } from "./tlsPins.ts";

const TEST_KEY = Buffer.from("test public key");
const TEST_KEY_PIN = "I8CF3xgCpsaH4JDiKvlg6tMZ/5+lYPm9XNCNVI3Z1B0=";

// A self-signed P-256 certificate made for this test.
const EC_CERT =
  "MIIBgzCCASmgAwIBAgIUJwFktt9m5/1JLtmRyYIjCSDQxtMwCgYIKoZIzj0EAwIwFzEVMBMGA1UEAwwMZXhhbXBsZS50ZXN0MB4XDTI2MTIxMjIzMDAxOVoXDTM2MTIwOTIzMDAxOVowFzEVMBMGA1UEAwwMZXhhbXBsZS50ZXN0MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEn/vMf6mL114geDjBMLXWjCdzV+skH0JL3j0v+Don3shlgDYEN/u98uOGoFzdfQonxptQpqsZ2MQZzXK4QrOB9aNTMFEwHQYDVR0OBBYEFE4Gi0WiAQ53lDfj4izm4cB48w8sMB8GA1UdIwQYMBaAFE4Gi0WiAQ53lDfj4izm4cB48w8sMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDSAAwRQIhAMiJlJI1KFDUEQPjWcYurO4xUxhltR5GUmCdROqaDynHAiAFH233eKUSVGYJrgpv/WOsKT6MgsG7J4YS9bx0ElrdbQ==";

const certFor = (names: string, pubkey: Buffer | null = TEST_KEY) =>
  ({ subject: { CN: "test" }, subjectaltname: names, pubkey }) as unknown as PeerCertificate;

describe("which hosts are pinned", () => {
  it("pins proton.me and every host under it", () => {
    expect(isPinnedHost("proton.me")).toBe(true);
    expect(isPinnedHost("drive-api.proton.me")).toBe(true);
    expect(isPinnedHost("fra-storage.proton.me")).toBe(true);
    expect(isPinnedHost("Drive-API.Proton.ME.")).toBe(true);
  });

  it("leaves look-alike and other hosts alone", () => {
    expect(isPinnedHost("proton.me.example.com")).toBe(false);
    expect(isPinnedHost("notproton.me")).toBe(false);
    expect(isPinnedHost("api.github.com")).toBe(false);
    expect(isPinnedHost("tile.openstreetmap.org")).toBe(false);
  });
});

describe("the pinned key check", () => {
  it("carries the same six pins as the Android app", () => {
    expect(PROTON_SPKI_PINS).toEqual([
      "drtmcR2kFkM8qJClsuWgUzxgBkePfRCkRpqUesyDmeE=",
      "YRGlaY0jyJ4Jw2/4M8FIftwbDIQfh8Sdro96CeEel54=",
      "AfMENBVvOS8MnISprtvyPsjKlPooqh8nMB/pvCrpJpw=",
      "CT56BhOTmj5ZIPgb/xD5mH8rY3BLo/MlhP7oPyJUEDo=",
      "35Dx28/uzN3LeltkCBQ8RHK0tlNSa2kCpCRGNp34Gxc=",
      "qYIukVc63DEITct8sFT7ebIq5qsWmuscaIKeJx+5J5A=",
    ]);
  });

  it("hashes the whole SPKI of an elliptic-curve certificate, not only its curve point", () => {
    const raw = Buffer.from(EC_CERT, "base64");
    const cert = { subject: { CN: "test" }, raw, pubkey: Buffer.from("curve point only") } as unknown as PeerCertificate;

    expect(spkiPinOf(cert)).toBe("uqX2e3wsi1wLLBlR1BaojqTQwHcu5ppg+VpNOuHg/iQ=");
  });

  it("gives no pin for a certificate that does not parse", () => {
    const cert = { subject: { CN: "test" }, raw: Buffer.from("not a certificate"), pubkey: TEST_KEY } as unknown as PeerCertificate;

    expect(spkiPinOf(cert)).toBeNull();
  });

  it("hashes the key as base64 SHA-256", () => {
    expect(spkiPinOf(certFor("DNS:proton.me"))).toBe(TEST_KEY_PIN);
  });

  it("refuses a Proton host whose key is not pinned", () => {
    const error = checkProtonServer("drive-api.proton.me", certFor("DNS:*.proton.me"));

    expect(error).toMatchObject({ code: PIN_MISMATCH });
    expect(error?.message).toContain("drive-api.proton.me");
  });

  it("refuses a Proton host whose certificate carries no key", () => {
    expect(checkProtonServer("proton.me", certFor("DNS:proton.me", null))).toMatchObject({ code: PIN_MISMATCH });
  });

  it("passes a Proton host whose key is pinned", () => {
    expect(checkProtonServer("drive-api.proton.me", certFor("DNS:*.proton.me"), [TEST_KEY_PIN])).toBeUndefined();
  });

  it("leaves the key of a host outside Proton unchecked", () => {
    expect(checkProtonServer("api.github.com", certFor("DNS:api.github.com"))).toBeUndefined();
  });

  it("still refuses a certificate made out to another name, pinned key or not", () => {
    const error = checkProtonServer("drive-api.proton.me", certFor("DNS:example.com"), [TEST_KEY_PIN]);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toMatchObject({ code: PIN_MISMATCH });
  });
});
