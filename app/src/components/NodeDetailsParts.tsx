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

import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { InfoIcon, LockIcon } from "./icons";
import { detailsFileName, exactBytes, type SignatureState } from "../lib/nodeDetails";
import { showAppToast } from "../lib/appToast";
import { locale } from "../lib/format";
import { useTn, type TFunc } from "../lib/i18n";
import "../styles/NodeDetails.css";

const PART_KEYS = { key: "nodeDetails.partKey", name: "nodeDetails.partName", content: "nodeDetails.partContent" } as const;

/**
 * One quiet line on whether Drive's signatures on the item held and whose they are, or naming
 * what failed. With `holdPlace` and nothing known yet, an empty line keeps the rows below still.
 */
export function SignatureBanner({ t, state, folder, holdPlace = false }: { t: TFunc; state: SignatureState | null; folder: boolean; holdPlace?: boolean }) {
  if (!state) return holdPlace ? <div className="nd-banner" aria-hidden /> : null;
  const text = state.verified
    ? t(folder ? "nodeDetails.verifiedFolder" : "nodeDetails.verifiedFile", { who: state.by ?? t("nodeDetails.anonymous") })
    : t("nodeDetails.unverified", { parts: state.failed.map((p) => t(PART_KEYS[p])).join(", ") });
  return (
    <div className={`nd-banner${state.verified ? "" : " failed"}`} role="status" title={text}>
      {state.verified ? <LockIcon size={14} /> : <InfoIcon size={14} />}
      <span>{text}</span>
    </div>
  );
}

export type AdvancedFacts = {
  uid: string;
  storageSize?: number | null;
  claimedSize?: number | null;
  sha1?: string | null;
  imported?: boolean;
};

/**
 * The rows of the advanced details as `dt`/`dd` pairs, for the caller's own list, and the two
 * downloads of the details as JSON, saved where the user picks in a save dialog.
 */
export function AdvancedRows({
  t,
  item,
  facts,
  save,
}: {
  t: TFunc;
  item: { name: string; folder: boolean };
  facts: AdvancedFacts;
  /** Writes the details to the file picked; `sensitive` false leaves names and addresses out. */
  save?: (path: string, sensitive: boolean) => Promise<unknown>;
}) {
  const tn = useTn();
  const [saving, setSaving] = useState(false);
  const run = async (sensitive: boolean) => {
    if (!save) return;
    const path = await invoke<string | null>("pick_details_file", {
      defaultName: detailsFileName(item.name, item.folder, sensitive),
      filterName: "JSON",
    }).catch(() => null);
    if (!path) return;
    setSaving(true);
    try {
      await save(path, sensitive);
      showAppToast(tn("myFilesView.downloaded", 1));
    } catch {
      showAppToast(t("nodeDetails.saveFailed"));
    } finally {
      setSaving(false);
    }
  };
  const row = (label: string, value: string, mono = false) => (
    <>
      <dt>{label}</dt>
      <dd className={mono ? "nd-mono" : undefined}>{value}</dd>
    </>
  );
  return (
    <>
      {typeof facts.storageSize === "number" && row(t("nodeDetails.sizeBytes"), exactBytes(facts.storageSize, locale))}
      {typeof facts.claimedSize === "number" && row(t("nodeDetails.originalSizeBytes"), exactBytes(facts.claimedSize, locale))}
      {facts.sha1 && row("SHA1", facts.sha1, true)}
      {facts.imported !== undefined && row(t("nodeDetails.easySwitch"), t(facts.imported ? "nodeDetails.yes" : "nodeDetails.no"))}
      {row(t("nodeDetails.uid"), facts.uid, true)}
      {save && (
        <>
          <dt>{t("nodeDetails.download")}</dt>
          <dd>
            <span className="nd-saves">
              <button className="nd-save" disabled={saving} onClick={() => void run(true)}>
                {t("nodeDetails.fullData")}
              </button>
              <button className="nd-save" disabled={saving} onClick={() => void run(false)}>
                {t("nodeDetails.noSensitive")}
              </button>
            </span>
          </dd>
        </>
      )}
    </>
  );
}
