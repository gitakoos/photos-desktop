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

// The host's copy of the sidecar's type table (sidecar/proton/fileTypes.ts), held to it row for row
// by the test below: what the device copy, the file-manager drive and the frame staging take.

use std::io::Read;
use std::path::Path;

/// Extension (lowercase, no dot) and the media type the upload sends for it.
pub(crate) const FILE_TYPES: &[(&str, &str)] = &[
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("jpe", "image/jpeg"),
    ("png", "image/png"),
    ("webp", "image/webp"),
    ("gif", "image/gif"),
    ("avif", "image/avif"),
    ("heic", "image/heic"),
    ("heif", "image/heif"),
    ("hif", "image/heif"),
    ("tif", "image/tiff"),
    ("tiff", "image/tiff"),
    ("bmp", "image/bmp"),
    ("jxl", "image/jxl"),
    ("dng", "image/x-adobe-dng"),
    ("cr2", "image/x-canon-cr2"),
    ("cr3", "image/x-canon-cr3"),
    ("crw", "image/x-canon-crw"),
    ("nef", "image/x-nikon-nef"),
    ("nrw", "image/x-nikon-nrw"),
    ("arw", "image/x-sony-arw"),
    ("sr2", "image/x-sony-sr2"),
    ("srf", "image/x-sony-srf"),
    ("raf", "image/x-fuji-raf"),
    ("orf", "image/x-olympus-orf"),
    ("rw2", "image/x-panasonic-rw2"),
    ("raw", "image/x-panasonic-raw"),
    ("pef", "image/x-pentax-pef"),
    ("ptx", "image/x-pentax-ptx"),
    ("srw", "image/x-samsung-srw"),
    ("erf", "image/x-epson-erf"),
    ("dcr", "image/x-kodak-dcr"),
    ("k25", "image/x-kodak-k25"),
    ("kdc", "image/x-kodak-kdc"),
    ("mrw", "image/x-minolta-mrw"),
    ("x3f", "image/x-sigma-x3f"),
    ("iiq", "image/x-phaseone-iiq"),
    ("3fr", "image/x-hasselblad-3fr"),
    ("fff", "image/x-hasselblad-fff"),
    ("mef", "image/x-mamiya-mef"),
    ("rwl", "image/x-leica-rwl"),
    ("mp4", "video/mp4"),
    ("m4v", "video/x-m4v"),
    ("mov", "video/quicktime"),
    ("qt", "video/quicktime"),
    ("webm", "video/webm"),
    ("mkv", "video/x-matroska"),
    ("3gp", "video/3gpp"),
    ("3gpp", "video/3gpp"),
    ("3g2", "video/3gpp2"),
    ("avi", "video/x-msvideo"),
    ("wmv", "video/x-ms-wmv"),
    ("asf", "video/x-ms-asf"),
    ("mpg", "video/mpeg"),
    ("mpeg", "video/mpeg"),
    ("mpe", "video/mpeg"),
    ("flv", "video/x-flv"),
    ("ogv", "video/ogg"),
    ("ts", "video/mp2t"),
    ("mts", "video/mp2t"),
    ("m2ts", "video/mp2t"),
];

/// The camera RAW stills.
pub(crate) const RAW_EXTENSIONS: &[&str] = &[
    "dng", "cr2", "cr3", "crw", "nef", "nrw", "arw", "sr2", "srf", "raf", "orf", "rw2", "raw", "pef", "ptx",
    "srw", "erf", "dcr", "k25", "kdc", "mrw", "x3f", "iiq", "3fr", "fff", "mef", "rwl",
];

/// The stills the sidecar's sharp decodes itself; every other photo is pictured here.
pub(crate) const SHARP_DECODES: &[&str] = &["jpg", "jpeg", "jpe", "png", "webp", "gif", "avif", "tif", "tiff"];

/// Extensions other files share, taken only when the first bytes match: `.ts` and `.mts` are also
/// TypeScript source, and `.raw` is also the raw dump of many devices besides Panasonic cameras.
const SNIFFED_EXTENSIONS: &[&str] = &["ts", "mts", "raw"];

/// The bytes a content check reads: two 192-byte packets, the most any check needs.
const HEAD_BYTES: usize = 392;

/// The media type for an extension (lowercase, no dot), or `None` for one the upload does not take.
pub(crate) fn media_type(ext: &str) -> Option<&'static str> {
    FILE_TYPES.iter().find(|(e, _)| *e == ext).map(|(_, mime)| *mime)
}

pub(crate) fn is_upload_extension(ext: &str) -> bool {
    media_type(ext).is_some()
}

pub(crate) fn is_video_extension(ext: &str) -> bool {
    media_type(ext).is_some_and(|m| m.starts_with("video/"))
}

pub(crate) fn is_raw_extension(ext: &str) -> bool {
    RAW_EXTENSIONS.contains(&ext)
}

/// Whether `head` starts an MPEG transport stream: the 0x47 sync byte on every packet the head
/// holds whole, at least two, 188 bytes apart, or 192 apart behind the 4-byte timestamp an M2TS
/// packet carries.
pub(crate) fn is_mpeg_ts_head(head: &[u8]) -> bool {
    let synced = |from: usize, step: usize| {
        let packets = head.len().saturating_sub(from) / step;
        packets >= 2 && (0..packets).all(|i| head[from + i * step] == 0x47)
    };
    synced(0, 188) || synced(4, 192)
}

/// Whether `head` starts a Panasonic RAW: the TIFF header variant `IIU\0`.
pub(crate) fn is_panasonic_raw_head(head: &[u8]) -> bool {
    head.starts_with(b"IIU\0")
}

/// Whether `head`, the first bytes of a file whose extension is `ext`, are what the extension stands for.
pub(crate) fn head_matches(ext: &str, head: &[u8]) -> bool {
    match ext {
        "raw" => is_panasonic_raw_head(head),
        "ts" | "mts" => is_mpeg_ts_head(head),
        _ => true,
    }
}

/// Whether the file at `path`, whose extension is `ext`, is one the upload takes: by its extension,
/// and for an extension other files share, by its first bytes as well.
pub(crate) fn is_media_file(path: &Path, ext: &str) -> bool {
    if !is_upload_extension(ext) {
        return false;
    }
    if !SNIFFED_EXTENSIONS.contains(&ext) {
        return true;
    }
    let mut head = Vec::with_capacity(HEAD_BYTES);
    std::fs::File::open(path)
        .and_then(|f| f.take(HEAD_BYTES as u64).read_to_end(&mut head))
        .is_ok_and(|_| head_matches(ext, &head))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIDECAR_TABLE: &str = include_str!("../../../sidecar/proton/fileTypes.ts");

    fn quoted(line: &str) -> Vec<String> {
        line.split('"').skip(1).step_by(2).map(str::to_string).collect()
    }

    fn sidecar_block(name: &str) -> &'static str {
        let start = SIDECAR_TABLE.find(&format!("export const {name}")).expect("block");
        let rest = &SIDECAR_TABLE[start..];
        let end = ["\n];", "]);"].iter().filter_map(|m| rest.find(m)).min().expect("end");
        &rest[..end]
    }

    #[test]
    fn the_rows_are_the_sidecars_in_its_order() {
        let rows: Vec<(String, String)> = sidecar_block("FILE_TYPES")
            .lines()
            .filter(|l| l.trim_start().starts_with("[\""))
            .map(|l| {
                let q = quoted(l);
                (q[0].clone(), q[1].clone())
            })
            .collect();
        let ours: Vec<(String, String)> = FILE_TYPES.iter().map(|(e, m)| (e.to_string(), m.to_string())).collect();
        assert_eq!(ours, rows);
    }

    #[test]
    fn the_raw_and_sharp_lists_are_the_sidecars() {
        let raw: Vec<String> = sidecar_block("RAW_EXTENSIONS").lines().skip(1).flat_map(quoted).collect();
        assert_eq!(RAW_EXTENSIONS.iter().map(|s| s.to_string()).collect::<Vec<_>>(), raw);
        let sharp: Vec<String> = quoted(sidecar_block("SHARP_DECODES").lines().next().unwrap());
        assert_eq!(SHARP_DECODES.iter().map(|s| s.to_string()).collect::<Vec<_>>(), sharp);
    }

    #[test]
    fn a_type_is_known_by_its_extension() {
        assert_eq!(media_type("hif"), Some("image/heif"));
        assert_eq!(media_type("srw"), Some("image/x-samsung-srw"));
        assert!(is_video_extension("wmv"));
        assert!(!is_video_extension("jxl"));
        assert!(is_raw_extension("cr3"));
        assert!(!is_upload_extension("txt"));
    }

    fn packets(len: usize, at: &[usize]) -> Vec<u8> {
        let mut head = vec![0u8; len];
        for &i in at {
            head[i] = 0x47;
        }
        head
    }

    #[test]
    fn a_transport_stream_is_told_from_source_text() {
        assert!(is_mpeg_ts_head(&packets(392, &[0, 188])));
        assert!(is_mpeg_ts_head(&packets(392, &[4, 196])));
        assert!(!is_mpeg_ts_head(&packets(392, &[0])));
        assert!(!is_mpeg_ts_head(&packets(100, &[0])));
        assert!(!is_mpeg_ts_head(&packets(200, &[0, 188])));
        assert!(!is_mpeg_ts_head("export const a = 1;\n".repeat(30).as_bytes()));
    }

    #[test]
    fn a_ts_or_mts_file_is_taken_only_when_it_holds_a_transport_stream() {
        let dir = std::env::temp_dir().join(format!("pfp-filetypes-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let stream = dir.join("clip.ts");
        let source = dir.join("index.mts");
        std::fs::write(&stream, packets(600, &[0, 188, 376])).unwrap();
        std::fs::write(&source, "export const a = 1;\n".repeat(40)).unwrap();
        let taken = (is_media_file(&stream, "ts"), is_media_file(&source, "mts"), is_media_file(&dir.join("gone.ts"), "ts"));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(taken, (true, false, false));
    }

    #[test]
    fn a_raw_file_is_taken_only_with_the_panasonic_header() {
        let dir = std::env::temp_dir().join(format!("pfp-filetypes-raw-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let panasonic = dir.join("P1000001.RAW");
        let dump = dir.join("sensor.raw");
        let tiff = dir.join("plain.raw");
        std::fs::write(&panasonic, [b"IIU\0".as_slice(), &[8, 0, 0, 0], &[0; 64]].concat()).unwrap();
        std::fs::write(&dump, [0x12u8; 600]).unwrap();
        std::fs::write(&tiff, [b"II*\0".as_slice(), &[8, 0, 0, 0]].concat()).unwrap();
        let taken = (is_media_file(&panasonic, "raw"), is_media_file(&dump, "raw"), is_media_file(&tiff, "raw"), is_media_file(&dir.join("gone.raw"), "raw"));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(taken, (true, false, false, false));
    }

    #[test]
    fn the_panasonic_header_is_told_from_its_first_four_bytes() {
        assert!(is_panasonic_raw_head(b"IIU\0\x08\0\0\0"));
        assert!(!is_panasonic_raw_head(b"IIU"));
        assert!(!is_panasonic_raw_head(b"MMU\0"));
        assert!(head_matches("rw2", b"anything"));
    }

    #[test]
    fn every_other_type_is_taken_by_its_extension_alone() {
        let nowhere = Path::new("no-such-file");
        assert!(is_media_file(nowhere, "m2ts"));
        assert!(is_media_file(nowhere, "jpg"));
        assert!(!is_media_file(nowhere, "txt"));
    }
}
