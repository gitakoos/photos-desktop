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

//! A video on this computer the Windows webview cannot play, played as a fragmented MP4 the app's
//! ffmpeg makes from the file while it plays, served on a loopback port of the host's own. The host
//! serves it rather than the sidecar because a file opened from Explorer plays with no sign-in and
//! no sidecar. The same plan as the sidecar's for a Drive video (`sidecar/proton/videoConvert.ts`).

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

use tauri::AppHandle;

use crate::video_compress::ff;

/// How the picture reaches the player: copied as it is, copied HEVC tagged for the player, or H.264.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum PlanVideo {
    Copy,
    Hvc1,
    X264,
}

/// How the sound reaches it: AAC or MP3 copied, encoded as AAC, or left out.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum PlanAudio {
    CopyAac,
    CopyMp3,
    Aac,
    None,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct Plan {
    video: PlanVideo,
    audio: PlanAudio,
}

/// The codecs ffprobe read off a video, `None` for a stream it does not have.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Probed {
    video: Option<String>,
    audios: Vec<String>,
    duration_s: f64,
}

/// What a converted video's address asks for.
#[derive(Clone, Copy, PartialEq, Debug)]
struct Ask {
    start_s: f64,
    hevc_plays: bool,
    encode: bool,
    audio: u32,
    burn: Option<u32>,
}

const MAX_START_S: f64 = 48.0 * 3600.0;
const MAX_TRACK: u32 = 63;
const PROBE_LIMIT: Duration = Duration::from_secs(30);
const REQUEST_HEAD_MAX: usize = 8 * 1024;
const PIECE: usize = 256 * 1024;

/// What to copy and what to encode; a drawn-in subtitle always encodes the picture.
pub(crate) fn choose_plan(probed: Option<&Probed>, hevc_plays: bool, encode: bool, audio: u32, burn: bool) -> Plan {
    let Some(probed) = probed else { return Plan { video: PlanVideo::X264, audio: PlanAudio::Aac } };
    let video = match probed.video.as_deref() {
        _ if encode || burn => PlanVideo::X264,
        Some("h264") => PlanVideo::Copy,
        Some("hevc") if hevc_plays => PlanVideo::Hvc1,
        _ => PlanVideo::X264,
    };
    let audio = match probed.audios.get(audio as usize).map(String::as_str).filter(|c| !c.is_empty()) {
        None => PlanAudio::None,
        Some(_) if encode => PlanAudio::Aac,
        Some("aac") => PlanAudio::CopyAac,
        Some("mp3") => PlanAudio::CopyMp3,
        Some(_) => PlanAudio::Aac,
    };
    Plan { video, audio }
}

const FIT_1920: &str = "scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";

/// ffmpeg's arguments for the fragmented MP4 of `src` from `start_s`, cut on the input side of a file.
pub(crate) fn convert_args(src: &str, plan: Plan, start_s: f64, audio: u32, burn: Option<u32>) -> Vec<String> {
    let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostdin"].map(String::from).to_vec();
    if start_s > 0.0 {
        a.extend(["-ss".to_string(), format!("{start_s:.3}")]);
    }
    a.extend(["-i".to_string(), src.to_string()]);
    match burn {
        Some(n) => a.extend(["-filter_complex".to_string(), format!("[0:v:0][0:s:{n}]overlay=eof_action=pass,{FIT_1920}[v]"), "-map".to_string(), "[v]".to_string()]),
        None => a.extend(["-map".to_string(), "0:v:0".to_string()]),
    }
    if plan.audio != PlanAudio::None {
        a.extend(["-map".to_string(), format!("0:a:{audio}?")]);
    }
    a.extend(["-sn", "-dn"].map(String::from));
    // Encoded no larger than 1920 on a side, so a 4K clip keeps up with the player.
    let video: &[&str] = match plan.video {
        PlanVideo::X264 if burn.is_some() => &["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"],
        PlanVideo::X264 => &["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-vf", FIT_1920],
        PlanVideo::Hvc1 => &["-c:v", "copy", "-tag:v", "hvc1"],
        PlanVideo::Copy => &["-c:v", "copy"],
    };
    // AAC from a transport stream carries ADTS headers, which an MP4 holds without.
    let audio: &[&str] = match plan.audio {
        PlanAudio::None => &["-an"],
        PlanAudio::Aac => &["-c:a", "aac", "-ac", "2"],
        PlanAudio::CopyAac => &["-c:a", "copy", "-bsf:a", "aac_adtstoasc"],
        PlanAudio::CopyMp3 => &["-c:a", "copy"],
    };
    a.extend(video.iter().chain(audio).map(|s| s.to_string()));
    a.extend(["-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "pipe:1"].map(String::from));
    a
}

/// The codecs and length in ffprobe's JSON for a file, passing over a cover picture.
pub(crate) fn probed_from(read: &serde_json::Value) -> Probed {
    let empty = Vec::new();
    let streams = read["streams"].as_array().unwrap_or(&empty);
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"].as_i64().unwrap_or(0) == 0);
    let audios = streams.iter().filter(|s| s["codec_type"] == "audio").map(|s| s["codec_name"].as_str().unwrap_or("").to_string()).collect();
    let duration_s = read["format"]["duration"].as_str().and_then(|d| d.parse::<f64>().ok()).filter(|d| d.is_finite() && *d > 0.0);
    Probed { video: video.and_then(|s| s["codec_name"].as_str()).map(String::from), audios, duration_s: duration_s.unwrap_or(0.0) }
}

pub(crate) fn probe_json(src: &str) -> Option<serde_json::Value> {
    let mut command = ff::command("ffprobe");
    command.args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams", src]);
    let out = output_within(&mut command, PROBE_LIMIT)?;
    serde_json::from_slice::<serde_json::Value>(&out).ok()
}

fn probe(src: &str) -> Option<Probed> {
    probe_json(src).map(|read| probed_from(&read))
}

fn output_within(command: &mut std::process::Command, limit: Duration) -> Option<Vec<u8>> {
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        stdout.read_to_end(&mut out).map(|_| out)
    });
    let started = std::time::Instant::now();
    let ended_well = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if started.elapsed() < limit => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let out = reader.join().ok()?.ok()?;
    ended_well.then_some(out)
}

// ---- The loopback server ----

struct Server {
    port: u16,
    token: String,
    files: Mutex<HashMap<String, PathBuf>>,
}

static SERVER: OnceLock<Result<Server, String>> = OnceLock::new();

pub(crate) fn random_hex() -> String {
    use aes_gcm::aead::Generate;
    <[u8; 16]>::generate().iter().map(|b| format!("{b:02x}")).collect()
}

/// The IANA dynamic range: the webview blocks some lower ports a bind to port 0 can be given, such as 6667.
const DYNAMIC_PORTS: std::ops::RangeInclusive<u16> = 49152..=65535;

fn random_port() -> u16 {
    use aes_gcm::aead::Generate;
    let span = u32::from(DYNAMIC_PORTS.end() - DYNAMIC_PORTS.start()) + 1;
    DYNAMIC_PORTS.start() + (u32::from(u16::from_le_bytes(<[u8; 2]>::generate())) % span) as u16
}

fn bind_dynamic(mut pick: impl FnMut() -> u16) -> std::io::Result<TcpListener> {
    let mut attempt = 0;
    loop {
        match TcpListener::bind(("127.0.0.1", pick())) {
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse && attempt < 50 => attempt += 1,
            result => return result,
        }
    }
}

fn server() -> Result<&'static Server, String> {
    SERVER
        .get_or_init(|| {
            let listener = bind_dynamic(random_port).map_err(|e| format!("the video server could not start: {e}"))?;
            let port = listener.local_addr().map_err(|e| e.to_string())?.port();
            std::thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    std::thread::spawn(move || answer(stream));
                }
            });
            Ok(Server { port, token: random_hex(), files: Mutex::new(HashMap::new()) })
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// The ffmpeg runs serving each file, so a rename or delete can stop the ones holding it open.
static RUNNING: Mutex<Vec<(PathBuf, Weak<Mutex<Child>>)>> = Mutex::new(Vec::new());

pub(crate) fn track(path: &Path, child: &Arc<Mutex<Child>>) {
    let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
    running.retain(|(_, run)| run.strong_count() > 0);
    running.push((path.to_path_buf(), Arc::downgrade(child)));
}

/// Stops every conversion reading `path` and waits for it to let the file go: Windows renames
/// or deletes no file another process holds open.
pub(crate) fn release(path: &Path) {
    let path = crate::strip_verbatim(path.to_path_buf());
    let runs: Vec<_> = RUNNING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .filter(|(p, _)| *p == path)
        .filter_map(|(_, run)| run.upgrade())
        .collect();
    for run in runs {
        let mut child = run.lock().unwrap_or_else(|e| e.into_inner());
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// The most files the server keeps an address for; the oldest goes first.
const FILES_KEPT: usize = 16;

/// Where a converted video's request asks to go: its file's id and what it asks for.
#[derive(Debug, PartialEq)]
struct Target<'a> {
    token: &'a str,
    id: &'a str,
    ask: Ask,
}

/// The id and ask in a request line's target `/c/<token>/<id>?ss=&hevc=&enc=`, or `None`.
fn parse_target(target: &str) -> Option<Target<'_>> {
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let mut parts = path.split('/');
    let (Some(""), Some("c"), Some(token), Some(id), None) = (parts.next(), parts.next(), parts.next(), parts.next(), parts.next()) else {
        return None;
    };
    let mut ask = Ask { start_s: 0.0, hevc_plays: false, encode: false, audio: 0, burn: None };
    for pair in query.split('&').filter(|p| !p.is_empty()) {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        match key {
            "ss" => ask.start_s = value.parse::<f64>().ok().filter(|s| s.is_finite() && (0.0..=MAX_START_S).contains(s))?,
            "hevc" => ask.hevc_plays = value == "1",
            "enc" => ask.encode = value == "1",
            "a" => ask.audio = track_number(value)?,
            "sub" => ask.burn = Some(track_number(value)?),
            _ => {}
        }
    }
    Some(Target { token, id, ask })
}

fn track_number(value: &str) -> Option<u32> {
    (value.len() <= 2 && value.bytes().all(|b| b.is_ascii_digit())).then(|| value.parse::<u32>().ok()).flatten().filter(|n| *n <= MAX_TRACK)
}

fn same_token(given: &str, token: &str) -> bool {
    given.len() == token.len() && given.bytes().zip(token.bytes()).fold(0u8, |d, (a, b)| d | (a ^ b)) == 0
}

/// The request line and the Host header of a request head, or `None` when it is not one.
fn read_head(stream: &TcpStream) -> Option<(String, String, Option<String>)> {
    let mut reader = BufReader::new(stream.take(REQUEST_HEAD_MAX as u64));
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut words = line.split_whitespace();
    let (method, target) = (words.next()?.to_string(), words.next()?.to_string());
    let mut host = None;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header).ok()? == 0 {
            return None;
        }
        let header = header.trim_end();
        if header.is_empty() {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            if name.trim().eq_ignore_ascii_case("host") {
                host = Some(value.trim().to_string());
            }
        }
    }
    Some((method, target, host))
}

fn refuse(mut stream: &TcpStream, status: &str) {
    let _ = write!(stream, "HTTP/1.1 {status}\r\nCache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
}

fn answer(stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let Ok(server) = server() else { return };
    let Some((method, target, host)) = read_head(&stream) else { return };
    if host.as_deref() != Some(format!("127.0.0.1:{}", server.port).as_str()) {
        return refuse(&stream, "403 Forbidden");
    }
    // A conversion is only started for a player that takes it.
    if method != "GET" {
        return refuse(&stream, "405 Method Not Allowed");
    }
    let Some(asked) = parse_target(&target) else { return refuse(&stream, "400 Bad Request") };
    if !same_token(asked.token, &server.token) {
        return refuse(&stream, "403 Forbidden");
    }
    let Some(path) = server.files.lock().ok().and_then(|f| f.get(asked.id).cloned()) else {
        return refuse(&stream, "404 Not Found");
    };
    let src = path.to_string_lossy().to_string();
    let ask = asked.ask;
    let plan = choose_plan(probe(&src).as_ref(), ask.hevc_plays, ask.encode, ask.audio, ask.burn.is_some());
    let child = ff::command("ffmpeg")
        .args(convert_args(&src, plan, ask.start_s, ask.audio, ask.burn))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut child) = child else { return refuse(&stream, "500 Internal Server Error") };
    let Some(out) = child.stdout.take() else { return refuse(&stream, "500 Internal Server Error") };
    let child = Arc::new(Mutex::new(child));
    track(&path, &child);
    stream_out(&child, out, stream);
}

/// Sends what ffmpeg writes as a chunked answer, starting with its first bytes: none is a 500, and
/// a failure partway ends the connection without the closing chunk, so the player errors rather
/// than ending quietly. ffmpeg is stopped the moment the player hangs up.
fn stream_out(child: &Mutex<Child>, mut out: std::process::ChildStdout, mut stream: TcpStream) {
    let mut piece = vec![0u8; PIECE];
    let mut started = false;
    let sent_all = loop {
        let n = match out.read(&mut piece) {
            Ok(0) | Err(_) => break true,
            Ok(n) => n,
        };
        if !started {
            started = true;
            let head = "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
            if stream.write_all(head.as_bytes()).is_err() {
                break false;
            }
        }
        let chunk = [format!("{n:x}\r\n").as_bytes(), &piece[..n], b"\r\n"].concat();
        if stream.write_all(&chunk).is_err() {
            break false;
        }
    };
    let mut child = child.lock().unwrap_or_else(|e| e.into_inner());
    if !sent_all {
        let _ = child.kill();
        let _ = child.wait();
        return;
    }
    let ended_well = child.wait().is_ok_and(|s| s.success());
    if !started {
        refuse(&stream, "500 Internal Server Error");
    } else if ended_well {
        let _ = stream.write_all(b"0\r\n\r\n");
    }
    let _ = stream.shutdown(std::net::Shutdown::Both);
}

/// Where the viewer plays a converted copy of a local video from, and the video's length (0 when
/// unknown). The address is the file's for as long as the app runs; the viewer adds `ss`, `hevc`
/// and `enc` to it.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertedVideo {
    url: String,
    duration_s: f64,
}

fn remember(server: &Server, path: &Path) -> String {
    let mut files = server.files.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((id, _)) = files.iter().find(|(_, p)| p.as_path() == path) {
        return id.clone();
    }
    if files.len() >= FILES_KEPT {
        files.clear();
    }
    let id = random_hex();
    files.insert(id.clone(), path.to_path_buf());
    id
}

/// A converted copy of the local video at `path` for the viewer to play. The same check as the
/// viewer's own URL for it: a real file, a video by the media table, outside the app's data.
#[tauri::command]
pub async fn local_video_convert(app: AppHandle, path: String) -> Result<ConvertedVideo, String> {
    let resolved = crate::strip_verbatim(crate::local_file::checked_media_path(&app, &path)?);
    if !crate::file_types::is_video_extension(&crate::local_file::extension_of(&resolved.to_string_lossy())) {
        return Err("that file is not a video".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let server = server()?;
        let duration_s = probe(&resolved.to_string_lossy()).map(|p| p.duration_s).unwrap_or(0.0);
        let id = remember(server, &resolved);
        Ok(ConvertedVideo { url: format!("http://127.0.0.1:{}/c/{}/{id}", server.port, server.token), duration_s })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn random_ports_stay_in_the_dynamic_range() {
        for _ in 0..1000 {
            assert!(DYNAMIC_PORTS.contains(&random_port()));
        }
    }

    #[test]
    fn a_taken_port_is_passed_over() {
        let taken = TcpListener::bind("127.0.0.1:0").unwrap();
        let busy = taken.local_addr().unwrap().port();
        let mut picks = vec![0, busy];

        let listener = bind_dynamic(|| picks.pop().unwrap()).unwrap();

        assert_ne!(listener.local_addr().unwrap().port(), busy);
    }

    fn probed(video: Option<&str>, audio: Option<&str>) -> Probed {
        Probed { video: video.map(String::from), audios: audio.into_iter().map(String::from).collect(), duration_s: 0.0 }
    }

    #[test]
    fn the_plan_is_the_sidecars() {
        let p = |v, a, hevc, enc| choose_plan(Some(&probed(v, a)), hevc, enc, 0, false);
        assert_eq!(p(Some("h264"), Some("aac"), false, false), Plan { video: PlanVideo::Copy, audio: PlanAudio::CopyAac });
        assert_eq!(p(Some("h264"), Some("mp3"), false, false), Plan { video: PlanVideo::Copy, audio: PlanAudio::CopyMp3 });
        assert_eq!(p(Some("h264"), Some("ac3"), false, false), Plan { video: PlanVideo::Copy, audio: PlanAudio::Aac });
        assert_eq!(p(Some("hevc"), Some("aac"), true, false), Plan { video: PlanVideo::Hvc1, audio: PlanAudio::CopyAac });
        assert_eq!(p(Some("hevc"), Some("aac"), false, false), Plan { video: PlanVideo::X264, audio: PlanAudio::CopyAac });
        assert_eq!(p(Some("wmv2"), Some("wmav2"), true, false), Plan { video: PlanVideo::X264, audio: PlanAudio::Aac });
        assert_eq!(p(Some("h264"), None, false, false), Plan { video: PlanVideo::Copy, audio: PlanAudio::None });
        assert_eq!(p(Some("h264"), Some("mp3"), true, true), Plan { video: PlanVideo::X264, audio: PlanAudio::Aac });
        assert_eq!(choose_plan(None, true, false, 0, false), Plan { video: PlanVideo::X264, audio: PlanAudio::Aac });
    }

    #[test]
    fn the_chosen_sound_track_decides_whether_the_sound_is_copied() {
        let two = Probed { video: Some("h264".into()), audios: vec!["aac".into(), "dts".into()], duration_s: 0.0 };
        assert_eq!(choose_plan(Some(&two), false, false, 1, false), Plan { video: PlanVideo::Copy, audio: PlanAudio::Aac });
        assert_eq!(choose_plan(Some(&two), false, false, 0, false), Plan { video: PlanVideo::Copy, audio: PlanAudio::CopyAac });
        assert_eq!(choose_plan(Some(&two), false, false, 5, false), Plan { video: PlanVideo::Copy, audio: PlanAudio::None });
    }

    #[test]
    fn a_burnt_in_subtitle_encodes_the_picture() {
        assert_eq!(choose_plan(Some(&probed(Some("h264"), Some("aac"))), false, false, 0, true), Plan { video: PlanVideo::X264, audio: PlanAudio::CopyAac });
    }

    #[test]
    fn the_chosen_sound_track_and_burnt_in_subtitle_are_mapped() {
        let args = convert_args("v.mkv", Plan { video: PlanVideo::X264, audio: PlanAudio::Aac }, 0.0, 2, Some(1)).join(" ");
        assert!(args.contains(&format!("-i v.mkv -filter_complex [0:v:0][0:s:1]overlay=eof_action=pass,{FIT_1920}[v] -map [v] -map 0:a:2?")), "{args}");
        assert!(args.contains("-c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac"), "{args}");
        assert!(!args.contains("-vf"), "{args}");
    }

    #[test]
    fn a_file_is_cut_on_the_input_side_and_written_as_a_fragmented_mp4() {
        let args = convert_args("C:\\v.mts", Plan { video: PlanVideo::Copy, audio: PlanAudio::CopyAac }, 75.25, 0, None).join(" ");
        assert!(args.contains("-ss 75.250 -i C:\\v.mts -map 0:v:0 -map 0:a:0?"), "{args}");
        assert!(args.contains("-c:v copy -c:a copy -bsf:a aac_adtstoasc"), "{args}");
        assert!(args.ends_with("-f mp4 -movflags frag_keyframe+empty_moov+default_base_moof pipe:1"), "{args}");
        assert!(!convert_args("v", Plan { video: PlanVideo::Copy, audio: PlanAudio::CopyMp3 }, 0.0, 0, None).contains(&"-ss".to_string()));
    }

    #[test]
    fn an_encode_is_h264_at_most_1920_on_a_side_and_a_silent_video_maps_no_sound() {
        let encoded = convert_args("v", Plan { video: PlanVideo::X264, audio: PlanAudio::None }, 0.0, 0, None).join(" ");
        assert!(encoded.contains("-c:v libx264 -preset veryfast -pix_fmt yuv420p -vf scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2 -an"), "{encoded}");
        assert!(!encoded.contains("0:a"), "{encoded}");
        let tagged = convert_args("v", Plan { video: PlanVideo::Hvc1, audio: PlanAudio::Aac }, 0.0, 0, None).join(" ");
        assert!(tagged.contains("-c:v copy -tag:v hvc1 -c:a aac -ac 2"), "{tagged}");
    }

    #[test]
    fn ffprobe_names_the_first_picture_and_sound_and_the_length() {
        let read = serde_json::json!({
            "streams": [
                { "codec_type": "video", "codec_name": "mjpeg", "disposition": { "attached_pic": 1 } },
                { "codec_type": "audio", "codec_name": "ac3" },
                { "codec_type": "video", "codec_name": "h264", "disposition": { "attached_pic": 0 } }
            ],
            "format": { "duration": "12.480000" }
        });
        assert_eq!(probed_from(&read), Probed { video: Some("h264".into()), audios: vec!["ac3".into()], duration_s: 12.48 });
        assert_eq!(probed_from(&serde_json::json!({ "format": { "duration": "N/A" } })), Probed::default());
    }

    #[test]
    fn a_request_names_its_token_file_start_and_wishes() {
        assert_eq!(
            parse_target("/c/tok/abc?ss=3.5&hevc=1&enc=1"),
            Some(Target { token: "tok", id: "abc", ask: Ask { start_s: 3.5, hevc_plays: true, encode: true, audio: 0, burn: None } })
        );
        assert_eq!(
            parse_target("/c/tok/abc"),
            Some(Target { token: "tok", id: "abc", ask: Ask { start_s: 0.0, hevc_plays: false, encode: false, audio: 0, burn: None } })
        );
    }

    #[test]
    fn a_request_names_its_sound_track_and_burnt_in_subtitle() {
        assert_eq!(parse_target("/c/tok/abc?a=2&sub=0").map(|t| (t.ask.audio, t.ask.burn)), Some((2, Some(0))));
        assert_eq!(parse_target("/c/tok/abc?a=64"), None);
        assert_eq!(parse_target("/c/tok/abc?a=-1"), None);
        assert_eq!(parse_target("/c/tok/abc?sub=x"), None);
    }

    #[test]
    fn a_request_for_anything_else_is_not_read_as_one() {
        assert_eq!(parse_target("/c/tok/abc?ss=-1"), None);
        assert_eq!(parse_target("/c/tok/abc?ss=NaN"), None);
        assert_eq!(parse_target("/c/tok/abc?ss=172801"), None);
        assert_eq!(parse_target("/c/tok/abc/more"), None);
        assert_eq!(parse_target("/v/tok/abc"), None);
        assert_eq!(parse_target("c/tok/abc"), None);
    }

    #[test]
    fn the_token_must_match_whole() {
        assert!(same_token("abcd", "abcd"));
        assert!(!same_token("abce", "abcd"));
        assert!(!same_token("abc", "abcd"));
    }

    fn request(port: u16, text: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.write_all(text.as_bytes()).unwrap();
        let mut out = String::new();
        let _ = stream.read_to_string(&mut out);
        out
    }

    #[test]
    fn the_server_answers_only_its_own_address_token_and_files() {
        let server = server().unwrap();
        let host = format!("127.0.0.1:{}", server.port);
        let get = |target: &str, host: &str| request(server.port, &format!("GET {target} HTTP/1.1\r\nHost: {host}\r\n\r\n"));

        assert!(get(&format!("/c/{}/nothing", server.token), "rebound.example").starts_with("HTTP/1.1 403"));
        assert!(get("/c/wrong/nothing", &host).starts_with("HTTP/1.1 403"));
        assert!(get(&format!("/c/{}/nothing", server.token), &host).starts_with("HTTP/1.1 404"));
        assert!(get(&format!("/c/{}/nothing?ss=-2", server.token), &host).starts_with("HTTP/1.1 400"));
        let head = request(server.port, &format!("HEAD /c/{}/nothing HTTP/1.1\r\nHost: {host}\r\n\r\n", server.token));
        assert!(head.starts_with("HTTP/1.1 405"), "{head}");
    }

    #[test]
    #[ignore = "needs a video named in PFP_TEST_VIDEO and the app's ffmpeg"]
    fn a_real_video_is_served_as_a_fragmented_mp4_from_a_later_start() {
        let Ok(src) = std::env::var("PFP_TEST_VIDEO") else { return };
        let server = server().unwrap();
        let id = remember(server, Path::new(&src));
        let host = format!("127.0.0.1:{}", server.port);
        for query in ["", "?ss=1", "?enc=1", "?a=1"] {
            let mut stream = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
            write!(stream, "GET /c/{}/{id}{query} HTTP/1.1\r\nHost: {host}\r\n\r\n", server.token).unwrap();
            let mut out = Vec::new();
            let _ = stream.read_to_end(&mut out);
            let text = String::from_utf8_lossy(&out);
            println!("{query}: {} bytes", out.len());
            assert!(text.starts_with("HTTP/1.1 200 OK"), "{query}");
            assert!(text.contains("moof") && text.ends_with("0\r\n\r\n"), "{query}");
        }
    }

    #[test]
    fn a_release_stops_the_conversions_of_that_file_and_no_other() {
        let sleeper = || {
            let mut command = if cfg!(windows) { std::process::Command::new("ping") } else { std::process::Command::new("sleep") };
            if cfg!(windows) {
                command.args(["-n", "30", "127.0.0.1"]);
            } else {
                command.arg("30");
            }
            Arc::new(Mutex::new(command.stdout(Stdio::null()).spawn().unwrap()))
        };
        let (held, other) = (std::env::temp_dir().join("pfp-release-held.mts"), std::env::temp_dir().join("pfp-release-other.mts"));
        let (held_run, other_run) = (sleeper(), sleeper());
        track(&held, &held_run);
        track(&other, &other_run);

        release(&held);

        let held_ended = held_run.lock().unwrap().try_wait().unwrap().is_some();
        let other_ended = other_run.lock().unwrap().try_wait().unwrap().is_some();
        let _ = other_run.lock().unwrap().kill();
        let _ = other_run.lock().unwrap().wait();
        assert!(held_ended && !other_ended);
    }

    #[test]
    fn a_file_keeps_its_address() {
        let server = server().unwrap();
        let path = std::env::temp_dir().join("pfp-video-play-address.mts");
        assert_eq!(remember(server, &path), remember(server, &path));
    }
}
