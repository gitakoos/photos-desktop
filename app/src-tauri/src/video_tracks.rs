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

//! A local video's sound and subtitle tracks, its subtitle files, and its text subtitles as WebVTT.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};

use tauri::AppHandle;

use crate::video_compress::ff;

const SUBTITLE_EXTENSIONS: [&str; 4] = ["srt", "vtt", "ass", "ssa"];
const SUBTITLE_FILE_MAX: u64 = 8 * 1024 * 1024;
const TEXT_MAX: usize = 16 * 1024 * 1024;
const JOBS_KEPT: usize = 4;
const MAX_TRACK: u32 = 63;

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct SubtitleFile {
    path: String,
    name: String,
}

#[derive(serde::Serialize)]
pub struct LocalTracks {
    streams: Vec<serde_json::Value>,
    files: Vec<SubtitleFile>,
}

/// The subtitle files this session may read: those found beside a video and those picked.
static READABLE: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn allow(path: &Path) {
    let mut readable = READABLE.lock().unwrap_or_else(|e| e.into_inner());
    if !readable.iter().any(|p| p == path) {
        readable.push(path.to_path_buf());
    }
}

fn is_subtitle_name(name: &str) -> bool {
    SUBTITLE_EXTENSIONS.contains(&crate::local_file::extension_of(name).as_str())
}

/// The subtitle files named after `video_name`, like `Movie.srt`, `Movie.hu.srt` or `Movie.en.forced.ass`.
pub(crate) fn beside(video_name: &str, names: &[String]) -> Vec<String> {
    let stem = Path::new(video_name).file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    if stem.is_empty() {
        return Vec::new();
    }
    let mut found: Vec<String> = names
        .iter()
        .filter(|n| is_subtitle_name(n))
        .filter(|n| {
            let lower = n.to_lowercase();
            let Some(rest) = lower.strip_prefix(&stem) else { return false };
            rest.starts_with('.')
        })
        .cloned()
        .collect();
    found.sort();
    found
}

fn files_beside(video: &Path) -> Vec<SubtitleFile> {
    let (Some(dir), Some(name)) = (video.parent(), video.file_name()) else { return Vec::new() };
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let names: Vec<String> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    beside(&name.to_string_lossy(), &names)
        .into_iter()
        .map(|n| {
            let path = dir.join(&n);
            allow(&path);
            SubtitleFile { path: path.to_string_lossy().into_owned(), name: n }
        })
        .collect()
}

/// The sound and subtitle streams of the local video at `path` as ffprobe lists them, and the subtitle files beside it.
#[tauri::command]
pub async fn local_video_tracks(app: AppHandle, path: String) -> Result<LocalTracks, String> {
    let resolved = crate::strip_verbatim(crate::local_file::checked_media_path(&app, &path)?);
    tauri::async_runtime::spawn_blocking(move || {
        let read = crate::video_play::probe_json(&resolved.to_string_lossy()).unwrap_or(serde_json::Value::Null);
        let streams = read["streams"]
            .as_array()
            .map(|all| all.iter().filter(|s| s["codec_type"] == "audio" || s["codec_type"] == "subtitle").cloned().collect())
            .unwrap_or_default();
        Ok(LocalTracks { streams, files: files_beside(&resolved) })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A subtitle file the user picks for the video playing, its type limited to the ones read here.
#[tauri::command]
pub async fn pick_subtitle_file(window: tauri::WebviewWindow, filter_name: String) -> Option<SubtitleFile> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        window.dialog().file().set_parent(&window).add_filter(&filter_name, &SUBTITLE_EXTENSIONS).blocking_pick_file()
    })
    .await
    .ok()
    .flatten()?;
    let path = picked.into_path().ok()?;
    let name = path.file_name()?.to_string_lossy().into_owned();
    if !is_subtitle_name(&name) {
        return None;
    }
    allow(&path);
    Some(SubtitleFile { path: path.to_string_lossy().into_owned(), name })
}

/// The bytes of a subtitle file found beside a video or picked this session, as base64.
#[tauri::command]
pub async fn read_subtitle_file(path: String) -> Result<String, String> {
    let path = PathBuf::from(path);
    let allowed = READABLE.lock().unwrap_or_else(|e| e.into_inner()).contains(&path);
    if !allowed {
        return Err("that subtitle file was not offered".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
        if size > SUBTITLE_FILE_MAX {
            return Err("the subtitle file is too large".into());
        }
        let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
        Ok(base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---- Embedded subtitles read out while the video plays ----

/// ffmpeg's arguments for subtitle stream `n` of the file `src`, written as WebVTT a cue at a time.
pub(crate) fn subtitle_args(src: &str, n: u32) -> Vec<String> {
    let map = format!("0:s:{n}");
    ["-hide_banner", "-loglevel", "error", "-nostdin", "-i", src, "-map", &map, "-c:s", "webvtt", "-flush_packets", "1", "-f", "webvtt", "pipe:1"]
        .map(String::from)
        .to_vec()
}

#[derive(Default)]
struct Job {
    text: String,
    done: bool,
    failed: bool,
}

struct Running {
    job: Arc<Mutex<Job>>,
    child: Arc<Mutex<Child>>,
}

static JOBS: Mutex<Vec<(String, Running)>> = Mutex::new(Vec::new());

fn stop_running(running: &Running) {
    let mut child = running.child.lock().unwrap_or_else(|e| e.into_inner());
    let _ = child.kill();
    let _ = child.wait();
}

/// Appends what is valid UTF-8 at the front of `pending` to `job`, keeping a character cut in two for the next read.
fn take_text(pending: &mut Vec<u8>, job: &mut Job) -> bool {
    let valid = match std::str::from_utf8(pending) {
        Ok(text) => text.len(),
        Err(e) => e.valid_up_to(),
    };
    if job.text.len() + valid > TEXT_MAX {
        return false;
    }
    job.text.push_str(std::str::from_utf8(&pending[..valid]).unwrap_or_default());
    pending.drain(..valid);
    true
}

fn read_out(mut out: std::process::ChildStdout, job: &Arc<Mutex<Job>>, child: &Arc<Mutex<Child>>) {
    let mut pending = Vec::new();
    let mut piece = [0u8; 16 * 1024];
    let mut full = false;
    loop {
        let n = match out.read(&mut piece) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        pending.extend_from_slice(&piece[..n]);
        let mut job = job.lock().unwrap_or_else(|e| e.into_inner());
        if !take_text(&mut pending, &mut job) {
            full = true;
            break;
        }
    }
    let ended_well = {
        let mut child = child.lock().unwrap_or_else(|e| e.into_inner());
        if full {
            let _ = child.kill();
        }
        child.wait().is_ok_and(|s| s.success())
    };
    let mut job = job.lock().unwrap_or_else(|e| e.into_inner());
    job.done = true;
    job.failed = !full && !ended_well;
}

/// Starts reading subtitle stream `n` of the local video at `path` as WebVTT; the id to read it by.
#[tauri::command]
pub async fn local_subtitle_start(app: AppHandle, path: String, n: u32) -> Result<String, String> {
    if n > MAX_TRACK {
        return Err("no such subtitle track".into());
    }
    let resolved = crate::strip_verbatim(crate::local_file::checked_media_path(&app, &path)?);
    let mut child = ff::command("ffmpeg")
        .args(subtitle_args(&resolved.to_string_lossy(), n))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("ffmpeg: {e}"))?;
    let out = child.stdout.take().ok_or("ffmpeg gave no output")?;
    let child = Arc::new(Mutex::new(child));
    crate::video_play::track(&resolved, &child);
    let job = Arc::new(Mutex::new(Job::default()));
    let id = crate::video_play::random_hex();
    {
        let (job, child) = (job.clone(), child.clone());
        std::thread::spawn(move || read_out(out, &job, &child));
    }
    let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
    jobs.push((id.clone(), Running { job, child }));
    while jobs.len() > JOBS_KEPT {
        let (_, oldest) = jobs.remove(0);
        stop_running(&oldest);
    }
    Ok(id)
}

#[derive(serde::Serialize)]
pub struct TextRead {
    text: String,
    next: usize,
    done: bool,
    failed: bool,
}

/// What subtitle job `id` has written past `from`, and whether it has ended; None once it is gone.
#[tauri::command]
pub fn local_subtitle_read(id: String, from: usize) -> Option<TextRead> {
    let job = JOBS.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(i, _)| *i == id).map(|(_, r)| r.job.clone())?;
    let job = job.lock().unwrap_or_else(|e| e.into_inner());
    let at = if job.text.is_char_boundary(from.min(job.text.len())) { from.min(job.text.len()) } else { 0 };
    Some(TextRead { text: job.text[at..].to_string(), next: job.text.len(), done: job.done, failed: job.failed })
}

#[tauri::command]
pub fn local_subtitle_stop(id: String) {
    let running = {
        let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
        jobs.iter().position(|(i, _)| *i == id).map(|at| jobs.remove(at).1)
    };
    if let Some(running) = running {
        stop_running(&running);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_subtitle_files_of_a_video_share_its_name() {
        let found = beside("Movie.mkv", &names(&["Movie.srt", "movie.HU.srt", "Movie.en.forced.ass", "Movie.mkv", "Movie.txt", "Movie2.srt", "Other.vtt"]));
        assert_eq!(found, names(&["Movie.en.forced.ass", "Movie.srt", "movie.HU.srt"]));
    }

    #[test]
    fn a_video_with_no_subtitle_files_has_none() {
        assert!(beside("Clip.mp4", &names(&["Clip.jpg", "Clip.mp4", "Clipper.srt"])).is_empty());
    }

    #[test]
    fn a_subtitle_stream_is_written_as_webvtt_to_the_pipe() {
        assert_eq!(
            subtitle_args("C:\\v.mkv", 2).join(" "),
            "-hide_banner -loglevel error -nostdin -i C:\\v.mkv -map 0:s:2 -c:s webvtt -flush_packets 1 -f webvtt pipe:1"
        );
    }

    #[test]
    fn a_character_cut_between_two_reads_is_kept_for_the_next() {
        let mut job = Job::default();
        let word = "világ".as_bytes();
        let mut pending = word[..4].to_vec();
        assert!(take_text(&mut pending, &mut job));
        assert_eq!((job.text.as_str(), pending.len()), ("vil", 1));
        pending.extend_from_slice(&word[4..]);
        assert!(take_text(&mut pending, &mut job));
        assert_eq!((job.text.as_str(), pending.len()), ("világ", 0));
    }

    #[test]
    fn a_subtitle_file_not_offered_is_not_read() {
        let read = tauri::async_runtime::block_on(read_subtitle_file("C:\\nowhere\\secret.srt".into()));
        assert!(read.is_err());
    }
}
