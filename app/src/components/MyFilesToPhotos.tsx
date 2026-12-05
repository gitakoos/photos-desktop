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

import { Fragment, useEffect, useState } from "react";
import { useT, useTn } from "../lib/i18n";
import { backdropClose } from "../lib/backdrop";
import { joinPhotoVideoCounts } from "../lib/format";
import { myFilesApi } from "../lib/myFilesApi";
import { chosenFiles, initialChoice, type ChosenMyFile, type MyFilesPlan, type ToPhotosChoice } from "../lib/myFiles";
import { CheckIcon, CloseIcon, ImageIcon, PlayArrowIcon } from "./icons";
import "../styles/Confirm.css";
import "../styles/Settings.css";
import "../styles/AlbumDialogs.css";
import "../styles/LabelPicker.css";
import "../styles/MyFilesPicker.css";
import "../styles/MyFiles.css";

/** How many names of the files left behind the dialog spells out. */
const NAMED_SKIPPED = 3;

type Step = "mode" | "albums" | "photos" | "confirm";

const STEP_LABEL: Record<Step, string> = {
  mode: "myFilesView.stepMode",
  albums: "myFilesView.albums",
  photos: "myFilesView.stepPhotos",
  confirm: "myFilesView.stepConfirm",
};

const STEP_ASK: Record<Step, string> = {
  mode: "myFilesView.askMode",
  albums: "myFilesView.askAlbums",
  photos: "myFilesView.askPhotos",
  confirm: "myFilesView.askConfirm",
};

/**
 * Copy or Move to Photos from My files, one question at a time: copy or move, which folders
 * become albums and under what name, which photos and videos go, then what will happen.
 * A step with nothing to ask is left out. The files that are neither photo nor video stay put.
 */
export function MyFilesToPhotos({
  uids,
  move: initialMove,
  thumbs,
  observe,
  onStart,
  onCancel,
}: {
  uids: string[];
  move: boolean;
  thumbs: Record<string, string>;
  observe: (el: HTMLElement | null) => void;
  onStart: (files: ChosenMyFile[], move: boolean) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const tn = useTn();
  const [move, setMove] = useState(initialMove);
  const [plan, setPlan] = useState<MyFilesPlan | null>(null);
  const [failed, setFailed] = useState("");
  const [choice, setChoice] = useState<ToPhotosChoice>({ albums: [], off: new Set() });
  const [at, setAt] = useState(0);

  useEffect(() => {
    const stop = new AbortController();
    myFilesApi
      .plan(uids, stop.signal)
      .then((p) => {
        setPlan(p);
        setChoice(initialChoice(p));
      })
      .catch((e) => {
        if (!stop.signal.aborted) setFailed(String(e));
      });
    return () => stop.abort();
  }, [uids]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onCancel();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  const files = plan ? chosenFiles(plan, choice) : [];
  const total = plan?.media.length ?? 0;
  const steps: Step[] = [
    "mode",
    ...(choice.albums.length > 0 ? (["albums"] as const) : []),
    ...(total > 1 ? (["photos"] as const) : []),
    "confirm",
  ];
  const index = Math.min(at, steps.length - 1);
  const step = steps[index];
  const ready = plan !== null && total > 0;

  const toggleFile = (uid: string) =>
    setChoice((c) => {
      const off = new Set(c.off);
      if (off.has(uid)) off.delete(uid);
      else off.add(uid);
      return { ...c, off };
    });
  const setAlbum = (folderUid: string, change: { on?: boolean; name?: string }) =>
    setChoice((c) => ({ ...c, albums: c.albums.map((a) => (a.folderUid === folderUid ? { ...a, ...change } : a)) }));
  const allOn = choice.off.size === 0;
  const skipped = plan?.skipped ?? [];
  const skippedNames =
    skipped
      .slice(0, NAMED_SKIPPED)
      .map((s) => s.name)
      .join(", ") + (skipped.length > NAMED_SKIPPED ? ", …" : "");

  const chosenUids = new Set(files.map((f) => f.uid));
  const chosenMedia = plan?.media.filter((m) => chosenUids.has(m.uid)) ?? [];
  const videos = chosenMedia.filter((m) => m.mediaType.startsWith("video/")).length;
  const photos = chosenMedia.length - videos;
  const albumNames = [...new Set(files.map((f) => f.album).filter((a): a is string => !!a))];

  return (
    <div className="cf-backdrop" {...backdropClose(onCancel)}>
      <div className="cf-panel mfd-panel" role="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="ad-picker-head">
          <h3 className="cf-title">{t(move ? "myFilesView.moveTitle" : "myFilesView.copyTitle")}</h3>
          <button className="ad-close" onClick={onCancel} title={t("common.close")} aria-label={t("common.close")}>
            <CloseIcon size={18} />
          </button>
        </div>

        <ol className="mfd-steps">
          {steps.map((s, i) => (
            <Fragment key={s}>
              {i > 0 && <li className={`mfd-stepline${i <= index ? " done" : ""}`} aria-hidden />}
              <li className={`mfd-step${i === index ? " on" : i < index ? " done" : ""}`} aria-current={i === index ? "step" : undefined}>
                <span className="mfd-stepnum">{i < index ? <CheckIcon size={11} /> : i + 1}</span>
                <span className="mfd-steplabel">{t(STEP_LABEL[s])}</span>
              </li>
            </Fragment>
          ))}
        </ol>

        <div className="mfd-body">
          <h4 className="mfd-ask">{t(STEP_ASK[step])}</h4>

          {step === "mode" && (
            <>
              <div className="mfd-options" role="radiogroup">
                {[false, true].map((m) => (
                  <button
                    key={String(m)}
                    className={`mfd-option${move === m ? " on" : ""}`}
                    role="radio"
                    aria-checked={move === m}
                    onClick={() => setMove(m)}
                  >
                    <span className="mfd-radio" aria-hidden />
                    <span className="mfd-optiontext">
                      <b>{t(m ? "myFiles.move" : "myFiles.copy")}</b>
                      <span>{t(m ? "myFiles.moveDesc" : "myFiles.copyDesc")}</span>
                    </span>
                  </button>
                ))}
              </div>
              <p className="mfd-note">{t("myFilesView.toPhotosIntro")}</p>
              {failed && <div className="ad-error">{t("myFilesView.planFailed")}</div>}
              {!failed && !plan && <p className="mfd-note">{t("myFiles.looking")}</p>}
              {plan && total === 0 && <p className="mfd-note">{t("myFilesView.noMedia")}</p>}
            </>
          )}

          {step === "albums" && (
            <>
              <p className="mfd-note">{t("myFilesView.albumsSub")}</p>
              <div className="mfd-albums">
                {choice.albums.map((a) => (
                  <div className="mfd-albrow" key={a.folderUid}>
                    <button
                      className={`lp-mark ${a.on ? "all" : "none"} mfd-check`}
                      aria-pressed={a.on}
                      aria-label={a.name}
                      onClick={() => setAlbum(a.folderUid, { on: !a.on })}
                    >
                      {a.on ? <CheckIcon size={12} /> : null}
                    </button>
                    <input
                      className="mfd-name"
                      value={a.name}
                      disabled={!a.on}
                      maxLength={255}
                      aria-label={t("myFilesView.albumName")}
                      onChange={(e) => setAlbum(a.folderUid, { name: e.currentTarget.value })}
                    />
                    <span className="mfd-count">
                      {joinPhotoVideoCounts(a.photos, a.videos, tn("common.photoCount", a.photos), tn("common.videoCount", a.videos))}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}

          {step === "photos" && plan && (
            <>
              <div className="mfd-pickhead">
                <span>{t("myFilesView.chosenOf", { chosen: files.length, total })}</span>
                <button
                  className="mf-all"
                  onClick={() => setChoice((c) => ({ ...c, off: allOn ? new Set(plan.media.map((m) => m.uid)) : new Set() }))}
                >
                  {t(allOn ? "myFiles.selectNone" : "myFiles.selectAll")}
                </button>
              </div>
              <div className="mfd-pick">
                {plan.media.map((m) => {
                  const on = !choice.off.has(m.uid);
                  return (
                    <button
                      key={m.uid}
                      className={`mfd-tile${on ? " on" : ""}`}
                      aria-pressed={on}
                      title={m.name}
                      data-thumb={m.uid}
                      ref={observe}
                      onClick={() => toggleFile(m.uid)}
                    >
                      {thumbs[m.uid] ? <img src={thumbs[m.uid]} alt="" draggable={false} /> : <ImageIcon size={20} />}
                      {m.mediaType.startsWith("video/") && (
                        <span className="mf-video" aria-hidden>
                          <PlayArrowIcon size={12} />
                        </span>
                      )}
                      <span className={`lp-mark ${on ? "all" : "none"} mfd-tilemark`} aria-hidden>
                        {on ? <CheckIcon size={11} /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {step === "confirm" && (
            <>
              <dl className="mfd-summary">
                <dt>{t("importReview.timeline")}</dt>
                <dd>{joinPhotoVideoCounts(photos, videos, tn("common.photoCount", photos), tn("common.videoCount", videos))}</dd>
                <dt>{t("myFilesView.albums")}</dt>
                <dd>{albumNames.length > 0 ? albumNames.join(", ") : t("myFilesView.noAlbums")}</dd>
              </dl>
              <p className="mfd-note">{t(move ? "myFilesView.originalsGo" : "myFiles.copyDesc")}</p>
              {skipped.length > 0 && <p className="mfd-note">{tn("myFilesView.skipped", skipped.length, { names: skippedNames })}</p>}
            </>
          )}
        </div>

        <div className="cf-actions mfd-foot">
          {index === 0 ? (
            <button className="cf-btn" onClick={onCancel}>
              {t("common.cancel")}
            </button>
          ) : (
            <button className="cf-btn" onClick={() => setAt(index - 1)}>
              {t("common.back")}
            </button>
          )}
          {step === "confirm" ? (
            <button className="cf-btn primary" disabled={files.length === 0} onClick={() => onStart(files, move)}>
              {tn(move ? "myFilesView.moveItems" : "myFilesView.copyItems", files.length)}
            </button>
          ) : (
            <button className="cf-btn primary" disabled={!ready} onClick={() => setAt(index + 1)}>
              {t("common.next")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
