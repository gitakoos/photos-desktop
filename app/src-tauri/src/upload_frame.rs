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

// A picture of a file the sidecar's own thumbnailer cannot open.
//
// The upload makes its two thumbnails with sharp, which is a still-image library: handed
// a video it can do nothing, so every video reached Proton with no thumbnail at all and
// showed as a blank tile in every client that reads the stored one. The web client looks
// fine because it decodes the video itself, which is why this went unnoticed.
//
// On Windows, videos are drawn by the app's ffmpeg first so the workers keep independent
// decoder processes busy instead of funnelling every clip through one Shell COM surrogate.
// A clip ffmpeg cannot draw falls back to the Windows Shell/WIC picture; stills sharp cannot
// open stay Shell-first, with ffmpeg or the embedded RAW preview as their fallback. The
// Shell path uses `IShellItemImageFactory`, so its pictures are what Explorer itself shows.
//
// Why the host and not the sidecar: the RPC channel runs one way, host to sidecar, one
// request at a time. Rather than reverse it, the frontend asks for the frames before it
// asks for the upload and passes them along with it, so Windows-specific code stays in
// Rust, Proton-specific code stays in the sidecar, and no new channel exists.
//
// On macOS they all come from the app's own ffmpeg, the one it compresses videos with, which
// also draws a HEIC or HEIF still; a DNG gives its embedded preview there too.
//
// On Linux the same two answers come from GStreamer, the framework a Linux desktop
// already plays these files with; inside the Flatpak that is the runtime's copy and the
// decoders it and its codecs extension carry. The trade is the same one: nothing is
// decoded by code shipped here, and a file the machine cannot play gets no frame. Unlike
// the shell, GStreamer can seek, so the picture is taken a moment in rather than from an
// opening frame that is often black. HEIC and HEIF stills come from the runtime's libheif,
// whose FFmpeg plugin decodes the HEVC in them once the codecs extension is present.
//
// A camera RAW is drawn here from the JPEG preview it embeds (raw_still.rs), a HEIC, HEIF,
// JPEG XL or BMP still and any video the Shell or GStreamer cannot draw by that same system's
// fallback, and on Windows and macOS videos by the app's ffmpeg first.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use tauri::AppHandle;

use crate::local_file;

/// The staging folder, a sibling of the viewer's own rather than the same one: `pfp-view`
/// is the single folder the webview's asset protocol is scoped to, and a frame has no
/// business being reachable from there. Swept at startup by `reap_temp_leftovers`.
pub(crate) const FRAME_DIR: &str = "pfp-frame";

/// What Windows knows about one file that this app cannot work out for itself.
///
/// A duration exists only once something has opened the container, and no decoder ships
/// here, so this is the same trade the frame above makes: ask the shell, and report
/// nothing rather than guess when the machine cannot answer.
///
/// Every field is optional and absence is the honest answer. A zero is never written in
/// place of a missing value, because a zero reads downstream as a real measurement: a
/// video would claim to be no time long rather than of unknown length.
#[derive(Default, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    width: Option<u32>,
    height: Option<u32>,
    /// SECONDS, fractional. Drive stores this unit and the readers here scale it by a
    /// thousand, so anything else is a 1000x error in whatever displays it.
    duration_sec: Option<f64>,
}

impl MediaInfo {
    fn is_empty(&self) -> bool {
        self.width.is_none() && self.height.is_none() && self.duration_sec.is_none()
    }

    /// This answer with what `other` knew filled in where this has nothing, the size as a pair.
    fn or_from(mut self, other: MediaInfo) -> MediaInfo {
        if self.width.is_none() || self.height.is_none() {
            self.width = other.width;
            self.height = other.height;
        }
        if self.duration_sec.is_none() {
            self.duration_sec = other.duration_sec;
        }
        self
    }
}

/// What one call yields: the pictures and the media facts learned alongside them.
#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FramePrep {
    frames: HashMap<String, String>,
    media: HashMap<String, MediaInfo>,
}

/// `System.Media.Duration` counts 100-nanosecond units. Drive's `Media.Duration` is in
/// SECONDS, so this is the one conversion that matters: taking the raw value for
/// milliseconds renders a clip a ten-thousandth of its length, and this project has
/// already paid for a 1000x mistake in this exact field once.
///
/// A zero means the shell had no answer, which is not a duration of nothing.
/// Rounded to the millisecond, which is every bit of precision anything here displays.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn duration_seconds(hundred_ns: u64) -> Option<f64> {
    if hundred_ns == 0 {
        return None;
    }
    Some((hundred_ns as f64 / 10_000.0).round() / 1_000.0)
}


/// The longest edge asked of Windows.
///
/// The larger of the two thumbnails the upload makes is 1920, so carrying more pixels
/// than this to the resize buys nothing. It is a ceiling and never a stretch: the flag
/// that would scale a small picture up is deliberately not passed, so a file whose only
/// stored thumbnail is smaller comes back at its own size rather than blurred up to this.
const FRAME_EDGE: i32 = 1920;

/// How many frames are pulled at once.
///
/// Also the memory ceiling, and that is the reason for a bound rather than a thread per
/// file: each worker holds one decoded bitmap while it encodes, so a drop of two hundred
/// videos costs four of those at a time and not two hundred. Extraction is mostly waiting
/// on a decoder, so a handful of threads shortens a large drop considerably and more would
/// only contend.
const FRAME_WORKERS: usize = 4;

/// Whether the host should picture this one: every type the upload takes (file_types.rs) that the
/// sidecar's sharp cannot decode, which is every video and every still but the common ones. That
/// makes it the right set for the metadata too: the files sharp decodes have their dimensions read
/// off the decode the sidecar already does, and only these need asking about.
fn needs_host_frame(ext: &str) -> bool {
    crate::file_types::is_upload_extension(ext) && !crate::file_types::SHARP_DECODES.contains(&ext)
}

/// `needs_host_frame` for a file on disk, whose content also decides for an extension source code shares.
fn wants_frame(path: &Path) -> bool {
    let ext = local_file::extension_of(&path.to_string_lossy());
    needs_host_frame(&ext) && crate::file_types::is_media_file(path, &ext)
}

/// One file to fetch a frame for.
struct FrameJob {
    /// The path the sidecar will know this file by, which is the dropped spelling rather
    /// than the resolved one. The two can differ in case, and the map is looked up by
    /// what the sidecar has in hand.
    key: String,
    /// The same file, resolved and vetted, which is what actually gets read.
    src: PathBuf,
    /// Where the JPEG goes.
    dest: PathBuf,
}

fn frame_dir() -> PathBuf {
    std::env::temp_dir().join(FRAME_DIR)
}

/// A name no other staged frame can collide with, from the same source of randomness the
/// store's keys come from.
fn frame_name() -> String {
    use aes_gcm::aead::Generate;
    let raw = <[u8; 16]>::generate();
    let hex: String = raw.iter().map(|b| format!("{b:02x}")).collect();
    format!("frame-{hex}.jpg")
}

/// How deep into a dropped folder the walk goes: the sidecar's own bound in `walkMedia`.
const MAX_FOLDER_DEPTH: usize = 24;

/// Every dropped path that wants a frame, the files anywhere inside a dropped folder
/// included.
///
/// A folder becomes one album and everything under it uploads into that album, so a mixed
/// folder has to yield its videos here while its photos are left to sharp. The walk is the
/// sidecar's own (`walkMedia`): into sub-folders, never along a symbolic link, at most
/// `MAX_FOLDER_DEPTH` levels down. Walking less than the sidecar uploads is how a video in
/// a sub-folder went up without a thumbnail.
///
/// The spelling is what matters as much as the set. A folder's files are joined the way
/// the sidecar joins them, onto the dropped path exactly as it was given, so that the key
/// this produces is the path the sidecar will be holding when it looks one up.
fn frame_candidates(paths: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for path in paths {
        let Ok(info) = std::fs::metadata(path) else {
            continue;
        };
        if info.is_dir() {
            collect_folder_candidates(Path::new(path), 0, &mut out);
        } else if wants_frame(Path::new(path)) {
            out.push(path.clone());
        }
    }
    out
}

/// One folder's share of `frame_candidates`. The entry's own type is read rather than the
/// file's metadata, which neither follows a link nor opens anything.
fn collect_folder_candidates(dir: &Path, depth: usize, out: &mut Vec<String>) {
    if depth > MAX_FOLDER_DEPTH {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name();
        let full = dir.join(&name);
        if kind.is_dir() {
            collect_folder_candidates(&full, depth + 1, out);
        } else if kind.is_file() && wants_frame(&full) {
            out.push(full.to_string_lossy().into_owned());
        }
    }
}

/// The candidates that survive the same vetting every other caller-named path here gets,
/// each with the staged file it will be written to.
fn plan_frames(app: &AppHandle, paths: &[String]) -> Vec<FrameJob> {
    let dir = frame_dir();
    frame_candidates(paths)
        .into_iter()
        .filter_map(|key| {
            let src = local_file::checked_media_path(app, &key).ok()?;
            Some(FrameJob {
                key,
                // The shell parses a path rather than opening one, and it does not
                // understand the verbatim prefix canonicalising leaves behind.
                src: crate::strip_verbatim(src),
                dest: dir.join(frame_name()),
            })
        })
        .collect()
}

/// The shell's handle on one file, which both the picture and the properties come off.
///
/// `IShellItem2` rather than `IShellItemImageFactory` because it is the one that answers
/// properties; the imaging interface is cast from it below. The same underlying item
/// serves both, so a file is parsed and bound once however much is asked of it.
#[cfg(windows)]
fn shell_item(src: &Path) -> Result<windows::Win32::UI::Shell::IShellItem2, String> {
    use windows::core::HSTRING;
    use windows::Win32::UI::Shell::SHCreateItemFromParsingName;

    unsafe {
        SHCreateItemFromParsingName(&HSTRING::from(src), None)
            .map_err(|_| "the shell does not recognise this file".to_string())
    }
}

/// The property keys read below, which the `windows` crate does not generate: `propkey.h`
/// defines them as macros, so they are written out here. The formats are Windows' own
/// long-standing ones (Media, Video and Image), and the pids are the documented members.
#[cfg(windows)]
mod pkey {
    use windows::core::GUID;
    use windows::Win32::Foundation::PROPERTYKEY;

    const FMTID_MEDIA: GUID = GUID::from_u128(0x64440490_4C8B_11D1_8B70_080036B11A03);
    const FMTID_VIDEO: GUID = GUID::from_u128(0x64440491_4C8B_11D1_8B70_080036B11A03);
    const FMTID_IMAGE: GUID = GUID::from_u128(0x6444048F_4C8B_11D1_8B70_080036B11A03);

    /// System.Media.Duration, in 100-nanosecond units.
    pub const MEDIA_DURATION: PROPERTYKEY = PROPERTYKEY { fmtid: FMTID_MEDIA, pid: 3 };
    /// System.Video.FrameWidth / FrameHeight, in pixels.
    pub const VIDEO_WIDTH: PROPERTYKEY = PROPERTYKEY { fmtid: FMTID_VIDEO, pid: 3 };
    pub const VIDEO_HEIGHT: PROPERTYKEY = PROPERTYKEY { fmtid: FMTID_VIDEO, pid: 4 };
    /// System.Image.HorizontalSize / VerticalSize, in pixels.
    pub const IMAGE_WIDTH: PROPERTYKEY = PROPERTYKEY { fmtid: FMTID_IMAGE, pid: 3 };
    pub const IMAGE_HEIGHT: PROPERTYKEY = PROPERTYKEY { fmtid: FMTID_IMAGE, pid: 4 };
}

/// What the shell can say about one file's media, as far as it knows anything.
///
/// Every read is allowed to fail on its own: a machine with no decoder for this container
/// answers nothing, an audio file has no frame size, and a still has no duration. None of
/// those is an error, and none of them stops the others being asked.
///
/// The video frame size is asked for first and the image size second, because a file here
/// is either a video or one of the three stills sharp cannot decode, and the two property
/// sets do not overlap. The shell reports both as already-oriented display dimensions,
/// which is what has to be stored: a photo turned by its EXIF tag must report the turned
/// size or it will not match what the viewer draws.
#[cfg(windows)]
fn probe_media(item: &windows::Win32::UI::Shell::IShellItem2) -> MediaInfo {
    let mut info = MediaInfo::default();
    unsafe {
        info.duration_sec = item
            .GetUInt64(&pkey::MEDIA_DURATION)
            .ok()
            .and_then(duration_seconds);

        let dimension = |key| item.GetUInt32(key).ok().filter(|px| *px > 0);
        info.width = dimension(&pkey::VIDEO_WIDTH).or_else(|| dimension(&pkey::IMAGE_WIDTH));
        info.height = dimension(&pkey::VIDEO_HEIGHT).or_else(|| dimension(&pkey::IMAGE_HEIGHT));
    }
    // A pair is worth nothing by halves: whatever writes these needs both edges, and one
    // alone would be recorded as a dimension the file does not have.
    if info.width.is_none() || info.height.is_none() {
        info.width = None;
        info.height = None;
    }
    info
}

/// Ask the shell for one file's picture and write it out as a JPEG.
#[cfg(windows)]
fn grab_one(
    factory: &windows::Win32::Graphics::Imaging::IWICImagingFactory,
    item: &windows::Win32::UI::Shell::IShellItem2,
    dest: &Path,
) -> Result<(), String> {
    use windows::core::Interface;
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{DeleteObject, HPALETTE};
    use windows::Win32::Graphics::Imaging::{IWICBitmapSource, WICBitmapIgnoreAlpha};
    use windows::Win32::UI::Shell::{IShellItemImageFactory, SIIGBF_THUMBNAILONLY};

    unsafe {
        let item: IShellItemImageFactory = item
            .cast()
            .map_err(|_| "the shell offers no picture of this file".to_string())?;

        // THUMBNAILONLY is the whole guard against the thing that would otherwise make
        // this worse than useless: without it a file the machine cannot decode comes back
        // as the generic icon for its type, and that icon would upload as the photo's
        // thumbnail and look deliberate. With it, no real picture is an error, and an
        // error is a file that uploads exactly as it does today.
        //
        // A cached picture is welcome and is usually what arrives, because the folder was
        // just been browsed to find these files. It is not a lesser answer: the cache
        // holds what the same extractor produced for the same unchanged bytes.
        let bitmap = item
            .GetImage(SIZE { cx: FRAME_EDGE, cy: FRAME_EDGE }, SIIGBF_THUMBNAILONLY)
            .map_err(|_| "windows has no picture for this file".to_string())?;

        let encoded = (|| {
            // Alpha ignored rather than used: a shell thumbnail is opaque, but some
            // providers hand back a zeroed alpha channel they never meant as
            // transparency, and honouring that would composite the whole frame away to
            // black. The encoder drops the channel a line later regardless.
            let source: IWICBitmapSource = factory
                .CreateBitmapFromHBITMAP(bitmap, HPALETTE(std::ptr::null_mut()), WICBitmapIgnoreAlpha)
                .map_err(|_| "that picture could not be read".to_string())?
                .cast()
                .map_err(|_| "that picture could not be read".to_string())?;
            // Not turned upright on the way through, unlike the viewer's decode: the
            // shell applies orientation itself, so the picture arrives the right way up
            // and rotating it again would lay it on its side.
            local_file::encode_jpeg(factory, &source, dest)
        })();

        let _ = DeleteObject(bitmap.into());
        encoded
    }
}

/// One worker's share. Videos go to ffmpeg first; COM and its imaging factory are set up
/// once for the thread for Shell-first stills and Shell-fallback videos.
///
/// The thread is this module's own rather than one borrowed from the runtime's blocking
/// pool, and that is deliberate: a fresh thread has no apartment yet, so it can be put in
/// the single-threaded one that shell extensions expect. A pooled thread may already have
/// been placed in the multi-threaded apartment by an earlier decode, which never undoes
/// its own initialisation, and every thumbnail provider on the machine would then be
/// marshalled across apartments for no reason.
#[cfg(windows)]
fn grab_chunk(jobs: &[FrameJob], out: &mut [(bool, MediaInfo)]) {
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::Graphics::Imaging::{CLSID_WICImagingFactory, IWICImagingFactory};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };

    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let com_usable = hr.is_ok() || hr == RPC_E_CHANGED_MODE;
    let factory: Option<IWICImagingFactory> = if !com_usable {
        None
    } else {
        unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER) }.ok()
    };
    for (job, (made, info)) in jobs.iter().zip(out.iter_mut()) {
        if is_video(job) {
            let (drawn, own) = ff_video_frame(&job.src, &job.dest);
            *made = drawn;
            *info = own;
            if *made {
                if com_usable && (info.width.is_none() || info.height.is_none() || info.duration_sec.is_none()) {
                    if let Ok(item) = shell_item(&job.src) {
                        *info = probe_media(&item).or_from(std::mem::take(info));
                    }
                }
            } else if com_usable {
                if let Ok(item) = shell_item(&job.src) {
                    let shell = probe_media(&item);
                    *info = shell.or_from(std::mem::take(info));
                    if let Some(factory) = factory.as_ref() {
                        *made = grab_one(factory, &item, &job.dest).is_ok();
                    }
                }
            }
        } else {
            if com_usable {
                if let Some(factory) = factory.as_ref() {
                    if let Ok(item) = shell_item(&job.src) {
                        *info = probe_media(&item);
                        *made = grab_one(factory, &item, &job.dest).is_ok();
                    }
                }
            }
            if !*made {
                let (drawn, own) = drawn_here(job);
                *made = drawn;
                if info.is_empty() {
                    *info = own;
                }
            }
        }
        if !*made {
            // A half-written file would otherwise sit in the folder until the next
            // start, and the sidecar would hand sharp a truncated JPEG.
            let _ = std::fs::remove_file(&job.dest);
        }
    }

    // Owned here, unlike the viewer's decode, because this thread is about to end and
    // nothing else will ever run on it.
    if hr.is_ok() {
        unsafe { CoUninitialize() };
    }
}

/// How long the app's ffmpeg may take over one upload picture, so one bad file cannot stall a drop.
const FFMPEG_FRAME_LIMIT: std::time::Duration = std::time::Duration::from_secs(20);

/// The upload picture of a HEIC, HEIF, JPEG XL or BMP still drawn by the app's ffmpeg, for one the
/// platform's own decoder could not draw. False for anything else.
fn still_by_ffmpeg(job: &FrameJob) -> bool {
    crate::video_compress::ff::draws_still(&job.src)
        && crate::video_compress::ff::still(&job.src, &job.dest, Some(FRAME_EDGE as u32), FFMPEG_FRAME_LIMIT)
}

/// The upload picture of a camera RAW, its embedded preview, and for a DNG the image's size.
fn raw_by_preview(job: &FrameJob) -> (bool, MediaInfo) {
    let ext = local_file::extension_of(&job.src.to_string_lossy());
    let (made, size) = crate::raw_still::write_jpeg(&job.src, &ext, &job.dest);
    let mut info = MediaInfo::default();
    if let Some((width, height)) = size {
        info.width = Some(width);
        info.height = Some(height);
    }
    (made, info)
}

/// The picture this app draws itself of a file the platform's decoders could not: a RAW's preview,
/// a still or a video by the app's ffmpeg, with what that learned of the file.
fn drawn_here(job: &FrameJob) -> (bool, MediaInfo) {
    let ext = local_file::extension_of(&job.src.to_string_lossy());
    if crate::file_types::is_raw_extension(&ext) {
        raw_by_preview(job)
    } else if crate::file_types::is_video_extension(&ext) {
        ff_video_frame(&job.src, &job.dest)
    } else {
        (still_by_ffmpeg(job), MediaInfo::default())
    }
}

/// Which jobs produced a file and what the shell said about each, in the order given.
#[cfg(windows)]
fn run_jobs(jobs: &[FrameJob]) -> Vec<(bool, MediaInfo)> {
    // `chunks` panics on a zero size, which is what an empty job list would compute.
    if jobs.is_empty() {
        return Vec::new();
    }
    let mut out = vec![(false, MediaInfo::default()); jobs.len()];
    let chunk = jobs.len().div_ceil(FRAME_WORKERS.min(jobs.len()).max(1));
    std::thread::scope(|scope| {
        for (jobs, out) in jobs.chunks(chunk).zip(out.chunks_mut(chunk)) {
            scope.spawn(move || grab_chunk(jobs, out));
        }
    });
    out
}

/// The same workers off Windows, under the same bound on how many files are decoded at
/// once: a video asked of GStreamer, a HEIC or HEIF of libheif, and the rest drawn here.
#[cfg(target_os = "linux")]
fn run_jobs(jobs: &[FrameJob]) -> Vec<(bool, MediaInfo)> {
    let mut out = vec![(false, MediaInfo::default()); jobs.len()];
    if jobs.is_empty() {
        return out;
    }
    // No GStreamer at all is the machine with no video decoder: its videos upload as they
    // always have, and the stills do not need it.
    let videos = gstreamer::init().is_ok();
    let chunk = jobs.len().div_ceil(FRAME_WORKERS.min(jobs.len()).max(1));
    std::thread::scope(|scope| {
        for (jobs, out) in jobs.chunks(chunk).zip(out.chunks_mut(chunk)) {
            scope.spawn(move || {
                for (job, slot) in jobs.iter().zip(out.iter_mut()) {
                    let ext = local_file::extension_of(&job.src.to_string_lossy());
                    *slot = match ext.as_str() {
                        "heic" | "heif" | "hif" => {
                            let (made, info) = still_media::heif(&job.src, &job.dest);
                            (made || still_by_ffmpeg(job), info)
                        }
                        _ if videos && crate::file_types::is_video_extension(&ext) => {
                            let (made, info) = gst_media::frame(&job.src, &job.dest);
                            if made {
                                (made, info)
                            } else {
                                let (drawn, own) = ff_video_frame(&job.src, &job.dest);
                                (drawn, if info.is_empty() { own } else { info })
                            }
                        }
                        _ => drawn_here(job),
                    };
                    if !slot.0 {
                        let _ = std::fs::remove_file(&job.dest);
                    }
                }
            });
        }
    });
    out
}

/// The same workers on macOS, every picture drawn here: a video and a HEIC, HEIF, JPEG XL or BMP
/// still by the app's own ffmpeg (video_compress.rs), and a RAW from the preview it embeds.
#[cfg(target_os = "macos")]
fn run_jobs(jobs: &[FrameJob]) -> Vec<(bool, MediaInfo)> {
    let mut out = vec![(false, MediaInfo::default()); jobs.len()];
    if jobs.is_empty() {
        return out;
    }
    let chunk = jobs.len().div_ceil(FRAME_WORKERS.min(jobs.len()).max(1));
    std::thread::scope(|scope| {
        for (jobs, out) in jobs.chunks(chunk).zip(out.chunks_mut(chunk)) {
            scope.spawn(move || {
                for (job, slot) in jobs.iter().zip(out.iter_mut()) {
                    *slot = drawn_here(job);
                    if !slot.0 {
                        let _ = std::fs::remove_file(&job.dest);
                    }
                }
            });
        }
    });
    out
}

/// A video's picture and description from the app's own ffmpeg: always on Windows and macOS,
/// and on Linux for one GStreamer could not draw. Described first and kept whatever the picture
/// does. The picture is taken a tenth of the way in and never later than a second, past the black
/// of a fade-in, as GStreamer takes it on Linux.
fn ff_video_frame(src: &Path, dest: &Path) -> (bool, MediaInfo) {
    let (info, at) = ff_video_info(src);
    let made = crate::video_compress::picture(src, dest, FRAME_EDGE as u32, at);
    if !made {
        let _ = std::fs::remove_file(dest);
    }
    (made, info)
}

#[cfg(windows)]
fn is_video(job: &FrameJob) -> bool {
    crate::file_types::is_video_extension(&local_file::extension_of(&job.src.to_string_lossy()))
}

/// A video's size and length as the app's ffprobe reads them, and where its picture is taken.
fn ff_video_info(src: &Path) -> (MediaInfo, f64) {
    let mut info = MediaInfo::default();
    let mut at = 0.0;
    if let Ok(read) = crate::video_compress::probe_within(&src.to_string_lossy(), FFMPEG_FRAME_LIMIT) {
        let side = |key: &str| read[key].as_u64().and_then(|v| u32::try_from(v).ok()).filter(|v| *v > 0);
        if let (Some(width), Some(height)) = (side("width"), side("height")) {
            let turned = matches!(read["rotation"].as_u64(), Some(90 | 270));
            let (width, height) = if turned { (height, width) } else { (width, height) };
            info.width = Some(width);
            info.height = Some(height);
        }
        let ms = read["durationMs"].as_u64().unwrap_or(0);
        if ms > 0 {
            info.duration_sec = Some(ms as f64 / 1000.0);
            at = (ms as f64 / 10_000.0).min(1.0);
        }
    }
    (info, at)
}

/// What GStreamer can say about one file, and the picture it can draw of it.
#[cfg(target_os = "linux")]
mod gst_media {
    use std::path::Path;

    use gstreamer as gst;
    use gstreamer::prelude::*;
    use gstreamer_app::AppSink;
    use gstreamer_pbutils::prelude::*;
    use gstreamer_pbutils::{Discoverer, DiscovererResult};

    use super::{duration_seconds, quarter_turned, MediaInfo};

    /// The longest any one step on one file may take. A file that stalls its decoder is
    /// given up on like one with no decoder, so one bad clip cannot hold up a whole drop.
    const STEP: gst::ClockTime = gst::ClockTime::from_seconds(15);

    /// Where the picture is taken: a tenth of the way in, never later than a second. Past
    /// the black of a fade-in, and still the opening shot.
    const PICTURE_AT_MOST: gst::ClockTime = gst::ClockTime::from_seconds(1);

    /// A video's picture and description. Described first and kept whatever the picture
    /// does, as on Windows: a container the machine cannot draw still knows how long it is.
    pub fn frame(src: &Path, dest: &Path) -> (bool, MediaInfo) {
        let Ok(uri) = gst::glib::filename_to_uri(src, None) else {
            return (false, MediaInfo::default());
        };
        let (info, drawable) = probe(&uri);
        (drawable && grab(&uri, dest).is_ok(), info)
    }

    /// The file's length and display size, and whether it has a video stream this machine
    /// can decode, which decides whether a picture is worth asking for at all.
    pub fn probe(uri: &str) -> (MediaInfo, bool) {
        let mut info = MediaInfo::default();
        let Ok(discoverer) = Discoverer::new(STEP) else {
            return (info, false);
        };
        let Ok(found) = discoverer.discover_uri(uri) else {
            return (info, false);
        };
        // GStreamer counts nanoseconds, a hundred to the shell's unit, so the one
        // conversion and its rounding are shared rather than written twice.
        info.duration_sec = found
            .duration()
            .and_then(|d| duration_seconds(d.nseconds() / 100));
        let Some(video) = found.video_streams().into_iter().next() else {
            return (info, false);
        };
        let (width, height) = (video.width(), video.height());
        if width > 0 && height > 0 {
            let tags = video.tags().or_else(|| found.tags());
            let turned = tags
                .as_ref()
                .and_then(|t| t.get::<gst::tags::ImageOrientation>())
                .is_some_and(|o| quarter_turned(o.get()));
            let (width, height) = if turned { (height, width) } else { (width, height) };
            info.width = Some(width);
            info.height = Some(height);
        }
        (info, found.result() == DiscovererResult::Ok)
    }

    /// Decode one picture and write it to `dest` as a JPEG, turned upright.
    pub fn grab(uri: &str, dest: &Path) -> Result<(), String> {
        // The sound is left unlinked on purpose: decodebin fails only when no stream at
        // all is linked, and decoding audio would cost time for nothing.
        let pipeline = gst::parse_launch(
            "uridecodebin name=src ! videoconvert ! videoflip video-direction=auto ! \
             videoconvert ! jpegenc ! appsink name=sink sync=false max-buffers=1",
        )
        .map_err(|e| e.to_string())?
        .downcast::<gst::Pipeline>()
        .map_err(|_| "not a pipeline".to_string())?;
        let _stop = Stopped(&pipeline);
        pipeline.by_name("src").ok_or("no source")?.set_property("uri", uri);
        let sink = pipeline
            .by_name("sink")
            .and_then(|e| e.downcast::<AppSink>().ok())
            .ok_or("no sink")?;
        let bus = pipeline.bus().ok_or("no bus")?;

        pipeline.set_state(gst::State::Paused).map_err(|e| e.to_string())?;
        settle(&bus)?;
        if let Some(length) = pipeline.query_duration::<gst::ClockTime>() {
            let at = gst::ClockTime::from_nseconds(length.nseconds() / 10).min(PICTURE_AT_MOST);
            // A seek that is refused leaves the opening frame, which is still a picture.
            if at > gst::ClockTime::ZERO
                && pipeline
                    .seek_simple(gst::SeekFlags::FLUSH | gst::SeekFlags::KEY_UNIT, at)
                    .is_ok()
            {
                settle(&bus)?;
            }
        }
        let sample = sink.try_pull_preroll(STEP).ok_or("no picture")?;
        let buffer = sample.buffer().ok_or("no picture")?;
        let bytes = buffer.map_readable().map_err(|e| e.to_string())?;
        std::fs::write(dest, bytes.as_slice()).map_err(|e| e.to_string())
    }

    /// Wait for the pipeline to finish prerolling, or for it to fail.
    fn settle(bus: &gst::Bus) -> Result<(), String> {
        let message = bus
            .timed_pop_filtered(STEP, &[gst::MessageType::AsyncDone, gst::MessageType::Error])
            .ok_or("timed out")?;
        match message.view() {
            gst::MessageView::Error(e) => Err(e.error().to_string()),
            _ => Ok(()),
        }
    }

    /// Takes the pipeline down on every way out, so a failed file releases its decoder.
    struct Stopped<'a>(&'a gst::Pipeline);

    impl Drop for Stopped<'_> {
        fn drop(&mut self) {
            let _ = self.0.set_state(gst::State::Null);
        }
    }
}

/// A HEIC or HEIF still answered from the libheif the runtime carries.
#[cfg(target_os = "linux")]
mod still_media {
    use std::path::Path;

    use super::{fit, MediaInfo};

    /// A HEIC or HEIF still: the primary image, decoded upright (libheif applies the
    /// container's rotation and mirroring), fitted to `FRAME_EDGE` and written as a JPEG.
    /// Its size is the one after those transformations, the size every viewer draws.
    pub fn heif(src: &Path, dest: &Path) -> (bool, MediaInfo) {
        use libheif_rs::{ColorSpace, HeifContext, LibHeif, RgbChroma};

        let mut info = MediaInfo::default();
        // First, so the decoder plugins are loaded before anything is read.
        let lib = LibHeif::new();
        let Some(ctx) = src.to_str().and_then(|p| HeifContext::read_from_file(p).ok()) else {
            return (false, info);
        };
        let Ok(handle) = ctx.primary_image_handle() else {
            return (false, info);
        };
        if handle.width() > 0 && handle.height() > 0 {
            info.width = Some(handle.width());
            info.height = Some(handle.height());
        }
        let made = (|| {
            let image = lib.decode(&handle, ColorSpace::Rgb(RgbChroma::Rgb), None).ok()?;
            // The decoded picture has the transformations applied by definition, so once
            // there is one its size is the one to report.
            info.width = Some(image.width());
            info.height = Some(image.height());
            let (width, height) = fit(image.width(), image.height());
            let image = if (width, height) == (image.width(), image.height()) {
                image
            } else {
                image.scale(width, height, None).ok()?
            };
            let plane = image.planes().interleaved?;
            write_jpeg(dest, plane.data, plane.stride, plane.width, plane.height)
        })()
        .is_some();
        (made, info)
    }

    /// Tightly packed RGB rows out of a plane whose rows may be padded, as a JPEG.
    fn write_jpeg(dest: &Path, data: &[u8], stride: usize, width: u32, height: u32) -> Option<()> {
        let (w, h) = (u16::try_from(width).ok()?, u16::try_from(height).ok()?);
        let row = width as usize * 3;
        let mut rgb = Vec::with_capacity(row * height as usize);
        for y in 0..height as usize {
            rgb.extend_from_slice(data.get(y * stride..y * stride + row)?);
        }
        let encoder = jpeg_encoder::Encoder::new_file(dest, 90).ok()?;
        encoder.encode(&rgb, w, h, jpeg_encoder::ColorType::Rgb).ok()
    }
}

/// A size scaled down, never up, so its longer edge is at most `FRAME_EDGE`: the same
/// ceiling the shell is asked for, since the larger upload thumbnail is that size.
#[cfg(target_os = "linux")]
fn fit(width: u32, height: u32) -> (u32, u32) {
    let edge = FRAME_EDGE as u64;
    let long = width.max(height) as u64;
    if long <= edge {
        return (width, height);
    }
    let scale = |v: u32| ((v as u64 * edge + long / 2) / long).max(1) as u32;
    (scale(width), scale(height))
}

/// Whether an `image-orientation` tag turns the picture a quarter, which swaps its edges.
/// A phone held upright records a landscape frame and a rotate-90 tag, and the size stored
/// has to be the one every viewer draws, as the shell's already-turned size is.
#[cfg(target_os = "linux")]
fn quarter_turned(orientation: &str) -> bool {
    matches!(orientation, "rotate-90" | "rotate-270" | "flip-rotate-90" | "flip-rotate-270")
}

/// A JPEG of every dropped video, keyed by the path it was made from, and whatever the
/// shell knew about the same files.
///
/// Called by the frontend just before it starts an upload, and both maps are passed along
/// with it. A file that produced nothing is simply absent from either, and the sidecar
/// uploads it the way it always has: neither a thumbnail nor a duration is ever worth
/// failing an upload over.
///
/// The wait is the honest cost of having no reverse channel. It falls only on drops that
/// contain video, since nothing else is asked for, and four workers draw those in parallel
/// through ffmpeg before falling back to the Shell.
#[tauri::command]
pub async fn upload_frames(app: AppHandle, paths: Vec<String>) -> Result<FramePrep, String> {
    tauri::async_runtime::spawn_blocking(move || prepare(&app, &paths))
        .await
        .map_err(|e| format!("preparing those frames failed: {e}"))
}

/// The work behind `upload_frames`, for the file-manager drive too, whose drops upload
/// through the same path an in-app drop does. Blocking.
pub(crate) fn prepare(app: &AppHandle, paths: &[String]) -> FramePrep {
    let jobs = plan_frames(app, paths);
    if jobs.is_empty() {
        return FramePrep::default();
    }
    if std::fs::create_dir_all(frame_dir()).is_err() {
        return FramePrep::default();
    }

    let outcomes = run_jobs(&jobs);
    let mut prep = FramePrep::default();
    for (job, (made, info)) in jobs.iter().zip(outcomes) {
        if made {
            prep.frames
                .insert(job.key.clone(), job.dest.to_string_lossy().into_owned());
        }
        // An empty entry would only be a key the other side has to test for.
        if !info.is_empty() {
            prep.media.insert(job.key.clone(), info);
        }
    }

    // Counts only. A path or a file name here would be the user's own photo library
    // written to a log that gets pasted into bug reports.
    crate::note(
        app,
        &format!(
            "[frames] wanted {} made {} described {}",
            jobs.len(),
            prep.frames.len(),
            prep.media.len()
        ),
    );
    prep
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(width: Option<u32>, height: Option<u32>, duration_sec: Option<f64>) -> MediaInfo {
        MediaInfo { width, height, duration_sec }
    }

    #[test]
    fn a_shell_answer_without_a_size_takes_the_probed_one() {
        let merged = info(None, None, Some(2453.984)).or_from(info(Some(3840), Some(2160), Some(2454.0)));
        assert_eq!((merged.width, merged.height, merged.duration_sec), (Some(3840), Some(2160), Some(2453.984)));
    }

    #[test]
    fn a_shell_answer_with_a_size_keeps_it() {
        let merged = info(Some(1920), Some(1080), None).or_from(info(Some(3840), Some(2160), Some(60.0)));
        assert_eq!((merged.width, merged.height, merged.duration_sec), (Some(1920), Some(1080), Some(60.0)));
    }

    #[test]
    fn a_half_size_is_never_kept_beside_a_probed_one() {
        let merged = info(Some(1920), None, Some(5.0)).or_from(info(Some(3840), Some(2160), None));
        assert_eq!((merged.width, merged.height, merged.duration_sec), (Some(3840), Some(2160), Some(5.0)));
    }

    #[test]
    fn nothing_probed_leaves_the_shell_answer_as_it_was() {
        let merged = info(None, None, Some(12.5)).or_from(MediaInfo::default());
        assert_eq!((merged.width, merged.height, merged.duration_sec), (None, None, Some(12.5)));
    }

    /// A directory holding the named empty files, removed when the guard drops.
    struct TempTree(PathBuf);

    impl TempTree {
        fn new(tag: &str, names: &[&str]) -> Self {
            let dir = std::env::temp_dir().join(format!("pfp-frame-test-{tag}-{}", frame_name()));
            std::fs::create_dir_all(&dir).unwrap();
            for name in names {
                std::fs::write(dir.join(name), b"not really a video").unwrap();
            }
            TempTree(dir)
        }
        fn path(&self) -> String {
            self.0.to_string_lossy().into_owned()
        }
    }

    impl Drop for TempTree {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn only_what_the_sidecar_cannot_thumbnail_itself_is_pictured_here() {
        // Every video the sidecar accepts for upload.
        for (ext, mime) in crate::file_types::FILE_TYPES.iter().filter(|(_, m)| m.starts_with("video/")) {
            assert!(needs_host_frame(ext), "{ext} ({mime}) uploads with no thumbnail");
        }
        // And every still sharp has no decoder for.
        for ext in ["heic", "heif", "hif", "bmp", "jxl", "dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2", "srw", "3fr"] {
            assert!(needs_host_frame(ext), "{ext} uploads with no thumbnail");
        }
        // What sharp handles itself must never come here: that path already produces
        // correct thumbnails and a frame would only displace one.
        for ext in crate::file_types::SHARP_DECODES {
            assert!(!needs_host_frame(ext), "{ext} belongs to sharp");
        }
        // The caller lowercases, as everywhere else here.
        assert!(!needs_host_frame("MP4"));
        assert!(!needs_host_frame(""));
        assert!(!needs_host_frame("exe"));
    }

    #[cfg(windows)]
    #[test]
    fn ffmpeg_draws_a_video_and_cleans_up_a_failed_frame() {
        let tree = TempTree::new("ffmpeg", &[]);
        let clip = tree.0.join("clip.mp4");
        let status = match crate::video_compress::ff::command("ffmpeg")
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=64x48:rate=30:duration=1",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&clip)
            .status()
        {
            Ok(status) => status,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                eprintln!("skipped: the bundled ffmpeg is not built here");
                return;
            }
            Err(e) => panic!("run the bundled ffmpeg: {e}"),
        };
        assert!(status.success(), "the fixture clip was not written");

        let frame = tree.0.join("frame.jpg");
        let (made, info) = ff_video_frame(&clip, &frame);
        assert!(made, "ffmpeg drew no frame");
        assert_eq!((info.width, info.height), (Some(64), Some(48)));
        let duration = info.duration_sec.expect("a video duration");
        assert!((0.8..=1.2).contains(&duration), "the clip is one second, got {duration}");
        assert!(std::fs::read(&frame).unwrap().starts_with(&[0xFF, 0xD8]));

        let corrupt = tree.0.join("corrupt.mp4");
        std::fs::write(&corrupt, b"not a video").unwrap();
        let failed_frame = tree.0.join("failed.jpg");
        let (made, info) = ff_video_frame(&corrupt, &failed_frame);
        assert!(!made, "a corrupt video produced a frame");
        assert!(info.is_empty());
        assert!(!failed_frame.exists(), "a partial frame was left behind");
    }

    #[test]
    fn a_typescript_source_is_no_candidate_and_a_transport_stream_is() {
        let tree = TempTree::new("ts", &["index.ts"]);
        let mut stream = vec![0u8; 600];
        stream[0] = 0x47;
        stream[188] = 0x47;
        std::fs::write(tree.0.join("clip.ts"), stream).unwrap();
        std::fs::write(tree.0.join("index.ts"), "export const a = 1;\n".repeat(40)).unwrap();

        assert_eq!(frame_candidates(&[tree.path()]), vec![tree.0.join("clip.ts").to_string_lossy().into_owned()]);
    }

    #[test]
    fn a_dropped_file_is_a_candidate_only_when_it_needs_one() {
        let tree = TempTree::new("loose", &["clip.mp4", "photo.jpg"]);
        let video = Path::new(&tree.path()).join("clip.mp4").to_string_lossy().into_owned();
        let photo = Path::new(&tree.path()).join("photo.jpg").to_string_lossy().into_owned();

        assert_eq!(frame_candidates(&[video.clone()]), vec![video.clone()]);
        assert!(frame_candidates(&[photo.clone()]).is_empty(), "sharp handles this one");
        // Mixed, and the photo is left behind rather than the whole drop refused.
        assert_eq!(frame_candidates(&[photo, video.clone()]), vec![video]);
    }

    #[test]
    fn a_mixed_folder_yields_its_videos_and_leaves_its_photos_to_sharp() {
        // The album case: a folder becomes one, and its contents upload individually.
        let tree = TempTree::new("album", &["a.jpg", "b.mp4", "c.png", "d.mov", "e.heic", "f.CR3", "g.wmv", "h.jxl"]);
        let mut found = frame_candidates(&[tree.path()]);
        found.sort();

        let expect = |name: &str| Path::new(&tree.path()).join(name).to_string_lossy().into_owned();
        assert_eq!(found, vec![expect("b.mp4"), expect("d.mov"), expect("e.heic"), expect("f.CR3"), expect("g.wmv"), expect("h.jxl")]);
    }

    #[test]
    fn a_folder_candidate_is_spelled_the_way_the_sidecar_will_spell_it() {
        // The key is looked up by a path the sidecar built by joining the dropped folder
        // to the file's own name. A key that does not match is a thumbnail thrown away.
        let tree = TempTree::new("spelling", &["clip.mp4"]);
        let found = frame_candidates(&[tree.path()]);
        assert_eq!(found.len(), 1);
        assert!(found[0].starts_with(&tree.path()), "the dropped path is kept as given");
        assert!(found[0].ends_with("clip.mp4"));
    }

    #[test]
    fn a_drop_with_nothing_to_do_asks_for_nothing() {
        let tree = TempTree::new("photos", &["a.jpg", "b.png"]);
        assert!(frame_candidates(&[tree.path()]).is_empty(), "a photo drop does no extra work");
        assert!(frame_candidates(&[]).is_empty());
        // A path that is not there at all is skipped rather than failing the drop.
        assert!(frame_candidates(&["C:\\nowhere-at-all\\clip.mp4".to_string()]).is_empty());
    }

    #[test]
    fn a_duration_is_converted_from_the_shell_unit_to_the_one_drive_stores() {
        // The shell counts 100-nanosecond units and Drive stores seconds. Ten million of
        // the former make one of the latter, and getting that factor wrong is the 1000x
        // error this project has already paid for once.
        assert_eq!(duration_seconds(10_000_000), Some(1.0));
        assert_eq!(duration_seconds(75_000_000), Some(7.5));
        assert_eq!(duration_seconds(600_000_000), Some(60.0));
        // A two hour film, which must not come back as anything like two.
        assert_eq!(duration_seconds(72_000_000_000), Some(7200.0));

        // Sub-second clips survive rather than rounding away to nothing.
        assert_eq!(duration_seconds(5_000_000), Some(0.5));
        assert_eq!(duration_seconds(10_000), Some(0.001));

        // Rounded to the millisecond, which is all anything displays: the tail below a
        // thousandth of a second goes, and the seconds themselves never move.
        assert_eq!(duration_seconds(75_500_000), Some(7.55));
        assert_eq!(duration_seconds(75_004_999), Some(7.5));
        assert_eq!(duration_seconds(1_234_567), Some(0.123));
        // Half a millisecond goes up, never down to a shorter clip.
        assert_eq!(duration_seconds(75_005_000), Some(7.501));
    }

    #[test]
    fn a_file_the_shell_cannot_describe_reports_nothing_rather_than_zero() {
        // The honest answer for a machine with no decoder. A zero would read downstream
        // as a real measurement: a video claiming to be no time long.
        assert_eq!(duration_seconds(0), None);

        let empty = MediaInfo::default();
        assert!(empty.is_empty(), "nothing known means nothing sent");
        assert!(empty.duration_sec.is_none());

        let described = MediaInfo {
            width: Some(1920),
            height: Some(1080),
            duration_sec: None,
        };
        // A still has no duration and is still worth sending.
        assert!(!described.is_empty());
    }

    #[test]
    fn a_staged_frame_lands_in_its_own_folder_under_a_name_of_its_own() {
        // Never `pfp-view`: that folder is the one the webview can read.
        assert!(frame_dir().ends_with(FRAME_DIR));
        assert_ne!(FRAME_DIR, "pfp-view");

        let one = frame_name();
        assert!(one.starts_with("frame-") && one.ends_with(".jpg"));
        assert_ne!(one, frame_name(), "two frames would overwrite each other");
    }

    #[test]
    fn a_folder_is_walked_into_its_sub_folders_the_way_the_sidecar_walks_it() {
        // Everything under a dropped folder uploads into its one album, so a video two
        // levels down needs its frame as much as one at the top.
        let tree = TempTree::new("nested", &["top.mp4", "top.jpg"]);
        let root = tree.0.clone();
        std::fs::create_dir_all(root.join("2023").join("summer")).unwrap();
        std::fs::write(root.join("2023").join("clip.mov"), b"x").unwrap();
        std::fs::write(root.join("2023").join("summer").join("deep.webm"), b"x").unwrap();
        std::fs::write(root.join("2023").join("summer").join("still.png"), b"x").unwrap();

        let at = |parts: &[&str]| {
            parts.iter().fold(root.clone(), |p, part| p.join(part)).to_string_lossy().into_owned()
        };
        let mut expect = vec![
            at(&["top.mp4"]),
            at(&["2023", "clip.mov"]),
            at(&["2023", "summer", "deep.webm"]),
        ];
        expect.sort();
        let mut found = frame_candidates(&[tree.path()]);
        found.sort();
        assert_eq!(found, expect);
    }

    #[cfg(unix)]
    #[test]
    fn a_symbolic_link_inside_a_folder_is_never_followed() {
        // Nor does the sidecar follow one: a link's target is not part of the upload, and a
        // link back up the tree cannot loop.
        let outside = TempTree::new("outside", &["elsewhere.mp4"]);
        let tree = TempTree::new("links", &["own.mp4"]);
        let link = |name: &str| tree.0.join(name);
        std::os::unix::fs::symlink(&outside.0, link("linked-dir")).unwrap();
        std::os::unix::fs::symlink(outside.0.join("elsewhere.mp4"), link("linked.mp4")).unwrap();
        std::os::unix::fs::symlink(&tree.0, link("loop")).unwrap();

        assert_eq!(
            frame_candidates(&[tree.path()]),
            vec![tree.0.join("own.mp4").to_string_lossy().into_owned()]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_quarter_turn_swaps_the_edges_and_nothing_else_does() {
        for tag in ["rotate-90", "rotate-270", "flip-rotate-90", "flip-rotate-270"] {
            assert!(quarter_turned(tag), "{tag}");
        }
        for tag in ["rotate-0", "rotate-180", "flip-rotate-0", "flip-rotate-180", ""] {
            assert!(!quarter_turned(tag), "{tag}");
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_still_is_fitted_down_to_the_frame_edge_and_never_up() {
        assert_eq!(fit(4032, 3024), (1920, 1440));
        assert_eq!(fit(3024, 4032), (1440, 1920));
        assert_eq!(fit(1920, 1080), (1920, 1080));
        assert_eq!(fit(800, 600), (800, 600), "a small picture is never stretched");
        assert_eq!(fit(100_000, 10), (1920, 1), "a sliver keeps at least a pixel");
    }

    /// The real libheif of this machine. The fixture is HEVC, what an iPhone writes, where
    /// an HEVC encoder is present (the Flatpak runtime's codecs extension carries one),
    /// and AV1 otherwise, which goes through the same container and decode. Where libheif
    /// writes the requested quarter turn into the file, the size must come back turned.
    #[cfg(target_os = "linux")]
    #[test]
    fn libheif_decodes_a_heif_still_upright_to_a_jpeg() {
        use libheif_rs::{
            Channel, ColorSpace, CompressionFormat, EncoderQuality, EncodingOptions, HeifContext,
            Image, ImageOrientation, LibHeif, RgbChroma,
        };

        let lib = LibHeif::new();
        let Some((format, mut encoder)) = [CompressionFormat::Hevc, CompressionFormat::Av1]
            .into_iter()
            .find_map(|f| lib.encoder_for_format(f).ok().map(|e| (f, e)))
        else {
            eprintln!("skipped: no HEVC or AV1 encoder to build the fixture with");
            return;
        };
        eprintln!("fixture encoded as {format:?}");
        encoder.set_quality(EncoderQuality::Lossy(60)).unwrap();
        let (w, h) = (64u32, 32u32);
        let mut image = Image::new(w, h, ColorSpace::Rgb(RgbChroma::Rgb)).unwrap();
        image.create_plane(Channel::Interleaved, w, h, 8).unwrap();
        {
            let plane = image.planes_mut().interleaved.unwrap();
            for y in 0..h as usize {
                for x in 0..w as usize {
                    let i = y * plane.stride + x * 3;
                    plane.data[i..i + 3].copy_from_slice(&[200, (x * 4) as u8, (y * 8) as u8]);
                }
            }
        }
        // Stored landscape and tagged a quarter turn, as a phone held upright writes it.
        let mut options = EncodingOptions::new().unwrap();
        options.set_image_orientation(ImageOrientation::Rotate90Cw);
        let mut ctx = HeifContext::new().unwrap();
        ctx.encode_image(&image, &mut encoder, Some(options)).unwrap();
        let tree = TempTree::new("heif", &[]);
        let still = tree.0.join("still.heic");
        ctx.write_to_file(still.to_str().unwrap()).unwrap();
        let turned = std::fs::read(&still).unwrap().windows(4).any(|w| w == b"irot");
        eprintln!("the fixture carries a rotation: {turned}");

        let frame = tree.0.join("frame.jpg");
        let (made, info) = still_media::heif(&still, &frame);
        assert!(made, "a picture");
        let expect = if turned { (Some(32), Some(64)) } else { (Some(64), Some(32)) };
        assert_eq!((info.width, info.height), expect, "the size a viewer draws");
        assert!(info.duration_sec.is_none());
        assert!(std::fs::read(&frame).unwrap().starts_with(&[0xFF, 0xD8]), "a JPEG");

        // Something libheif cannot read is no picture and no size, not a failed upload.
        let junk = tree.0.join("junk.heic");
        std::fs::write(&junk, b"not a heif at all").unwrap();
        let (made, info) = still_media::heif(&junk, &tree.0.join("junk.jpg"));
        assert!(!made && info.is_empty());
    }

    /// End to end on this machine's GStreamer: a short clip is encoded, then described and
    /// pictured by the same code the upload runs.
    #[cfg(target_os = "linux")]
    #[test]
    fn gstreamer_describes_and_pictures_a_real_clip() {
        use gstreamer as gst;
        use gstreamer::prelude::*;

        gst::init().unwrap();
        // Making the clip needs an encoder the upload never uses. A machine without one
        // cannot build the fixture, which says nothing about the code under test.
        if gst::ElementFactory::find("vp8enc").is_none() || gst::ElementFactory::find("webmmux").is_none() {
            eprintln!("skipped: no vp8enc or webmmux to build the fixture with");
            return;
        }
        let tree = TempTree::new("gst", &[]);
        let clip = tree.0.join("clip.webm");
        let encode = gst::parse_launch(&format!(
            "videotestsrc num-buffers=60 ! video/x-raw,width=320,height=240,framerate=30/1 ! \
             vp8enc ! webmmux ! filesink location=\"{}\"",
            clip.display()
        ))
        .unwrap();
        encode.set_state(gst::State::Playing).unwrap();
        let done = encode.bus().unwrap().timed_pop_filtered(
            gst::ClockTime::from_seconds(60),
            &[gst::MessageType::Eos, gst::MessageType::Error],
        );
        encode.set_state(gst::State::Null).unwrap();
        assert!(
            matches!(done.as_ref().map(|m| m.view()), Some(gst::MessageView::Eos(_))),
            "the fixture clip was not written"
        );

        let uri = gst::glib::filename_to_uri(&clip, None).unwrap();
        let (info, drawable) = gst_media::probe(&uri);
        assert!(drawable, "a VP8 clip is decodable here");
        assert_eq!((info.width, info.height), (Some(320), Some(240)));
        let seconds = info.duration_sec.expect("a length");
        assert!((seconds - 2.0).abs() < 0.1, "two seconds at 30 fps, got {seconds}");

        let picture = tree.0.join("frame.jpg");
        gst_media::grab(&uri, &picture).expect("a picture");
        let bytes = std::fs::read(&picture).unwrap();
        assert!(bytes.starts_with(&[0xFF, 0xD8]), "a JPEG");
    }
}
