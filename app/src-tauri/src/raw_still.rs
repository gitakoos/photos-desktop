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

// The picture of a camera RAW still: the largest JPEG preview the camera embedded beside its sensor
// data, with the file's own orientation written into it. A DNG is read through its TIFF directories,
// which costs a few kilobytes; an ORF, CRW, MRW or X3F through the structure its maker names the
// preview in. Every other RAW (Canon, Nikon, Sony, Fujifilm, Panasonic, Pentax, Samsung and the
// rest), and any of those four that names none, is searched for its embedded JPEGs, and the one
// with the most pixels is taken. Sensor data stored as lossless JPEG is never taken for a picture.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// What a RAW still yields: its preview, upright by an EXIF tag, and for a DNG the image's size.
pub(crate) struct RawStill {
    pub jpeg: Vec<u8>,
    /// The image's size as it is displayed, known only for a DNG, whose directories state it.
    pub size: Option<(u32, u32)>,
}

/// The largest embedded preview taken: far above any real one, far below memory trouble.
const MAX_PREVIEW: u64 = 64 << 20;
/// The fewest pixels on an edge a preview needs: anything smaller is an icon, not a picture.
const MIN_EDGE: u16 = 16;
/// The most JPEG starts looked at in one file: real RAWs hold a handful, chance matches a few more.
const MAX_CANDIDATES: usize = 512;
/// How far into a CR3 its first metadata box is looked for.
const CR3_HEAD: usize = 256 * 1024;
/// How much of a TIFF-like RAW its first directory is read from.
const TIFF_HEAD: usize = 64 * 1024;

/// The RAW at `path`, whose extension is `ext`: its preview with the orientation written in, or
/// `None` when it embeds no picture that can be read.
pub(crate) fn read(path: &Path, ext: &str) -> Option<RawStill> {
    if ext == "dng" {
        if let Some(found) = dng::read(path) {
            if let Some(preview) = found.preview {
                return Some(RawStill { jpeg: with_orientation(&preview, found.orientation), size: found.size });
            }
        }
    }
    let mut file = File::open(path).ok()?;
    let scanned = largest_embedded_jpeg(&mut file).and_then(|(offset, len)| read_at(&mut file, offset, len as usize));
    // The maker's own structure first, unless the search found a larger picture than it names.
    let (jpeg, orientation) = match (vendor::read(path), scanned) {
        (Some(named), Some(found)) if pixels(&found) > pixels(&named.jpeg) => (found, named.orientation),
        (Some(named), _) => (named.jpeg, named.orientation),
        (None, Some(found)) => (found, container_orientation(&mut file)),
        (None, None) => return None,
    };
    let jpeg = match orientation {
        Some(orientation) => with_orientation(&strip_exif(&jpeg), orientation),
        None => jpeg,
    };
    Some(RawStill { jpeg, size: None })
}

/// Write the RAW at `src` as its preview JPEG into `dest`. True when a picture was written, with
/// the image's size when the RAW states it.
pub(crate) fn write_jpeg(src: &Path, ext: &str, dest: &Path) -> (bool, Option<(u32, u32)>) {
    match read(src, ext) {
        Some(still) => (std::fs::write(dest, &still.jpeg).is_ok(), still.size),
        None => (false, None),
    }
}

/// One JPEG start found in the file: where it is, its frame size, and where its first scan's data begins.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Candidate {
    offset: u64,
    width: u16,
    height: u16,
    data: u64,
}

/// Every offset where the bytes FF D8 FF start, in order, at most `MAX_CANDIDATES`.
fn jpeg_starts(file: &mut File) -> Vec<u64> {
    const CHUNK: usize = 1 << 20;
    let mut out = Vec::new();
    if file.seek(SeekFrom::Start(0)).is_err() {
        return out;
    }
    let mut buf = vec![0u8; CHUNK + 2];
    let mut carried = 0usize;
    let mut base = 0u64;
    loop {
        let Ok(n) = file.read(&mut buf[carried..]) else { break };
        if n == 0 {
            break;
        }
        let have = carried + n;
        for i in 0..have.saturating_sub(2) {
            if buf[i] == 0xFF && buf[i + 1] == 0xD8 && buf[i + 2] == 0xFF {
                out.push(base + i as u64);
                if out.len() >= MAX_CANDIDATES {
                    return out;
                }
            }
        }
        // The last two bytes may begin a start that ends in the next read.
        let keep = have.min(2);
        buf.copy_within(have - keep..have, 0);
        base += (have - keep) as u64;
        carried = keep;
    }
    out
}

fn pixels(jpeg: &[u8]) -> u64 {
    imagesize::blob_size(jpeg).map_or(0, |s| s.width as u64 * s.height as u64)
}

fn read_at(file: &mut File, at: u64, n: usize) -> Option<Vec<u8>> {
    file.seek(SeekFrom::Start(at)).ok()?;
    let mut out = vec![0; n];
    file.read_exact(&mut out).ok()?;
    Some(out)
}

/// The JPEG at `offset` read up to its first scan: a baseline, extended or progressive frame only.
/// A lossless, hierarchical or arithmetic-coded frame is a RAW's sensor data, never its preview.
fn candidate_at(file: &mut File, offset: u64) -> Option<Candidate> {
    let mut at = offset + 2;
    let mut frame: Option<(u16, u16)> = None;
    for _ in 0..64 {
        let head = read_at(file, at, 2)?;
        if head[0] != 0xFF {
            return None;
        }
        match head[1] {
            0xFF => at += 1,
            0x01 | 0xD0..=0xD7 => at += 2,
            0xD8 | 0xD9 => return None,
            marker => {
                let len = read_at(file, at + 2, 2).map(|b| u16::from_be_bytes([b[0], b[1]]))? as u64;
                if len < 2 {
                    return None;
                }
                match marker {
                    0xC0..=0xC2 => {
                        let sof = read_at(file, at + 4, 5)?;
                        frame = Some((u16::from_be_bytes([sof[3], sof[4]]), u16::from_be_bytes([sof[1], sof[2]])));
                    }
                    0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF => return None,
                    0xDA => {
                        let (width, height) = frame?;
                        return Some(Candidate { offset, width, height, data: at + 2 + len });
                    }
                    _ => {}
                }
                at += 2 + len;
            }
        }
    }
    None
}

/// Where the JPEG whose scan data starts at `data` ends: just past its EOI marker, the first FF D9
/// in the data, since a coded 0xFF is always followed by a stuffed zero or a restart marker.
fn jpeg_end(file: &mut File, data: u64, limit: u64) -> Option<u64> {
    const CHUNK: usize = 256 * 1024;
    file.seek(SeekFrom::Start(data)).ok()?;
    let mut buf = vec![0u8; CHUNK + 1];
    let mut carried = 0usize;
    let mut base = data;
    while base < limit {
        let n = file.read(&mut buf[carried..]).ok()?;
        if n == 0 {
            return None;
        }
        let have = carried + n;
        if let Some(i) = buf[..have].windows(2).position(|w| w == [0xFF, 0xD9]) {
            return Some(base + i as u64 + 2);
        }
        buf[0] = buf[have - 1];
        base += (have - 1) as u64;
        carried = 1;
    }
    None
}

/// The offset and length of the embedded JPEG with the most pixels.
fn largest_embedded_jpeg(file: &mut File) -> Option<(u64, u64)> {
    let len = file.metadata().ok()?.len();
    let starts = jpeg_starts(file);
    let mut candidates: Vec<Candidate> = starts
        .into_iter()
        .filter_map(|at| candidate_at(file, at))
        .filter(|c| c.width >= MIN_EDGE && c.height >= MIN_EDGE)
        .collect();
    candidates.sort_by_key(|c| std::cmp::Reverse(c.width as u64 * c.height as u64));
    candidates.into_iter().find_map(|c| {
        let end = jpeg_end(file, c.data, len.min(c.offset + MAX_PREVIEW))?;
        Some((c.offset, end - c.offset))
    })
}

/// The orientation the RAW's own metadata states: its first TIFF directory, for the TIFF-like RAWs
/// (with the Olympus and Panasonic variants of the header), or the TIFF in a CR3's first metadata
/// box. `None` when the file states none this can read, and the preview keeps its own.
fn container_orientation(file: &mut File) -> Option<u16> {
    let head = read_at(file, 0, 16)?;
    if is_tiff_header(&head) {
        let n = (file.metadata().ok()?.len() as usize).min(TIFF_HEAD);
        return tiff_orientation(&read_at(file, 0, n)?);
    }
    if &head[4..8] == b"ftyp" && &head[8..12] == b"crx " {
        let n = (file.metadata().ok()?.len() as usize).min(CR3_HEAD);
        let bytes = read_at(file, 0, n)?;
        let at = bytes.windows(4).position(|w| w == b"CMT1")?;
        return tiff_orientation(bytes.get(at + 4..)?);
    }
    None
}

/// A TIFF header, in either byte order, with the magic number of plain TIFF or of the Olympus (ORF)
/// and Panasonic (RW2) variants.
fn is_tiff_header(b: &[u8]) -> bool {
    matches!(
        b.get(0..4),
        Some([b'I', b'I', 0x2A, 0x00])
            | Some([b'M', b'M', 0x00, 0x2A])
            | Some([b'I', b'I', b'R', b'O'])
            | Some([b'I', b'I', b'R', b'S'])
            | Some([b'M', b'M', b'O', b'R'])
            | Some([b'I', b'I', 0x55, 0x00])
    )
}

/// The Orientation (1 to 8) in the first directory of the TIFF that `b` starts with; 1 when the
/// directory has none, `None` when `b` is no TIFF this can read.
fn tiff_orientation(b: &[u8]) -> Option<u16> {
    if !is_tiff_header(b) {
        return None;
    }
    let big = b[0] == b'M';
    let u16_at = |at: usize| b.get(at..at + 2).map(|s| if big { u16::from_be_bytes([s[0], s[1]]) } else { u16::from_le_bytes([s[0], s[1]]) });
    let u32_at = |at: usize| {
        b.get(at..at + 4)
            .map(|s| if big { u32::from_be_bytes([s[0], s[1], s[2], s[3]]) } else { u32::from_le_bytes([s[0], s[1], s[2], s[3]]) })
    };
    let ifd = u32_at(4)? as usize;
    let count = u16_at(ifd)? as usize;
    for i in 0..count.min(512) {
        let entry = ifd + 2 + i * 12;
        if u16_at(entry)? == 0x0112 {
            let value = u16_at(entry + 8)?;
            return Some(if (1..=8).contains(&value) { value } else { 1 });
        }
    }
    Some(1)
}

/// The EXIF orientation a JPEG carries, 1 when it carries none.
pub(crate) fn jpeg_orientation(jpeg: &[u8]) -> u16 {
    exif::Reader::new()
        .read_from_container(&mut std::io::Cursor::new(jpeg))
        .ok()
        .and_then(|m| m.get_field(exif::Tag::Orientation, exif::In::PRIMARY).and_then(|f| f.value.get_uint(0)))
        .and_then(|o| u16::try_from(o).ok())
        .filter(|o| (1..=8).contains(o))
        .unwrap_or(1)
}

/// The JPEG without the EXIF segments it carries, so the orientation written next is the only one.
fn strip_exif(jpeg: &[u8]) -> Vec<u8> {
    if !jpeg.starts_with(&[0xFF, 0xD8]) {
        return jpeg.to_vec();
    }
    let mut out = Vec::with_capacity(jpeg.len());
    out.extend_from_slice(&jpeg[..2]);
    let mut at = 2;
    while at + 4 <= jpeg.len() && jpeg[at] == 0xFF && (0xE0..=0xEF).contains(&jpeg[at + 1]) {
        let len = u16::from_be_bytes([jpeg[at + 2], jpeg[at + 3]]) as usize;
        let end = (at + 2 + len).min(jpeg.len());
        let exif = jpeg[at + 1] == 0xE1 && jpeg.get(at + 4..at + 10) == Some(b"Exif\0\0".as_slice());
        if !exif {
            out.extend_from_slice(&jpeg[at..end]);
        }
        at = end;
    }
    out.extend_from_slice(&jpeg[at..]);
    out
}

/// The JPEG with an EXIF segment carrying `orientation` put first, so whatever opens it turns it the
/// way the RAW says. Upright (1) or out of range leaves it untouched.
pub(crate) fn with_orientation(jpeg: &[u8], orientation: u16) -> Vec<u8> {
    if !(2..=8).contains(&orientation) || !jpeg.starts_with(&[0xFF, 0xD8]) {
        return jpeg.to_vec();
    }
    let mut out = Vec::with_capacity(jpeg.len() + 36);
    out.extend_from_slice(&[0xFF, 0xD8]);
    // APP1, 34 bytes: its own length, "Exif\0\0", a big-endian TIFF header, and one
    // directory holding the single Orientation entry.
    out.extend_from_slice(&[0xFF, 0xE1, 0x00, 0x22]);
    out.extend_from_slice(b"Exif\0\0");
    out.extend_from_slice(&[b'M', b'M', 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08]);
    out.extend_from_slice(&[0x00, 0x01]);
    out.extend_from_slice(&[0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01]);
    out.extend_from_slice(&orientation.to_be_bytes());
    out.extend_from_slice(&[0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    out.extend_from_slice(&jpeg[2..]);
    out
}

struct Tiff {
    file: File,
    len: u64,
    big_endian: bool,
}

impl Tiff {
    fn open(path: &Path) -> Option<Tiff> {
        let file = File::open(path).ok()?;
        let len = file.metadata().ok()?.len();
        Some(Tiff { file, len, big_endian: false })
    }

    fn bytes(&mut self, at: u64, n: usize) -> Option<Vec<u8>> {
        if at.checked_add(n as u64)? > self.len {
            return None;
        }
        self.file.seek(SeekFrom::Start(at)).ok()?;
        let mut out = vec![0; n];
        self.file.read_exact(&mut out).ok()?;
        Some(out)
    }

    fn u16_from(&self, b: &[u8]) -> u16 {
        let b = [b[0], b[1]];
        if self.big_endian { u16::from_be_bytes(b) } else { u16::from_le_bytes(b) }
    }

    fn u32_from(&self, b: &[u8]) -> u32 {
        let b = [b[0], b[1], b[2], b[3]];
        if self.big_endian { u32::from_be_bytes(b) } else { u32::from_le_bytes(b) }
    }

    fn u16_at(&mut self, at: u64) -> Option<u16> {
        let b = self.bytes(at, 2)?;
        Some(self.u16_from(&b))
    }

    fn u32_at(&mut self, at: u64) -> Option<u32> {
        let b = self.bytes(at, 4)?;
        Some(self.u32_from(&b))
    }
}

/// The preview a camera maker's own structure names, for the RAWs whose largest JPEG is not plainly
/// in a TIFF directory: Olympus (ORF, in its MakerNote), Canon's CRW (a CIFF heap record), Minolta
/// (MRW, in the TIFF of its TTW block) and Sigma (X3F, an image section). The file is told by its
/// first bytes, never by its name.
mod vendor {
    use super::{candidate_at, Tiff, MAX_PREVIEW};
    use std::path::Path;

    pub struct Found {
        pub jpeg: Vec<u8>,
        /// The orientation the file states; `None` keeps the preview's own.
        pub orientation: Option<u16>,
    }

    const MAX_ENTRIES: u64 = 512;
    const MAX_IFDS: usize = 8;
    /// How many CIFF heaps are read at most, so a heap that holds itself ends.
    const MAX_HEAPS: u32 = 64;
    const MAX_BLOCKS: usize = 16;

    const ORIENTATION: u16 = 0x0112;
    const JPEG_OFFSET: u16 = 0x0201;
    const JPEG_LENGTH: u16 = 0x0202;
    const EXIF_IFD: u16 = 0x8769;
    const MAKER_NOTE: u16 = 0x927C;
    const UNDEFINED: u16 = 7;

    const CIFF_JPEG: u16 = 0x2007;
    const CIFF_IMAGE_INFO: u16 = 0x1810;
    const X3F_JPEG: u32 = 18;

    #[derive(Clone, Copy)]
    struct Entry {
        tag: u16,
        kind: u16,
        count: u32,
        field: [u8; 4],
    }

    impl Tiff {
        fn entries(&mut self, ifd: u64) -> Vec<Entry> {
            let Some(count) = self.u16_at(ifd) else {
                return Vec::new();
            };
            (0..(count as u64).min(MAX_ENTRIES))
                .map_while(|i| {
                    let b = self.bytes(ifd + 2 + i * 12, 12)?;
                    Some(Entry {
                        tag: self.u16_from(&b[0..2]),
                        kind: self.u16_from(&b[2..4]),
                        count: self.u32_from(&b[4..8]),
                        field: [b[8], b[9], b[10], b[11]],
                    })
                })
                .collect()
        }

        fn next_ifd(&mut self, ifd: u64) -> u64 {
            let count = self.u16_at(ifd).unwrap_or(0) as u64;
            self.u32_at(ifd + 2 + count * 12).unwrap_or(0) as u64
        }

        /// A SHORT read as its first value, anything else as the four bytes' whole number, which
        /// for a value too big to fit is where it sits.
        fn value(&self, e: &Entry) -> u64 {
            if e.kind == 3 { self.u16_from(&e.field) as u64 } else { self.u32_from(&e.field) as u64 }
        }
    }

    fn find(entries: &[Entry], tag: u16) -> Option<Entry> {
        entries.iter().copied().find(|e| e.tag == tag)
    }

    /// The JPEG `len` bytes long at `at`, with its frame's pixel count (0 when unread). Some Minolta
    /// cameras write its first byte as zero, which is put right.
    fn jpeg_at(tiff: &mut Tiff, at: u64, len: u64) -> Option<(u64, Vec<u8>)> {
        if !(4..=MAX_PREVIEW).contains(&len) {
            return None;
        }
        let mut bytes = tiff.bytes(at, len as usize)?;
        if !matches!(bytes[0], 0xFF | 0x00) || bytes[1..3] != [0xD8, 0xFF] {
            return None;
        }
        bytes[0] = 0xFF;
        let pixels = candidate_at(&mut tiff.file, at).map_or(0, |c| c.width as u64 * c.height as u64);
        Some((pixels, bytes))
    }

    fn largest_of(tiff: &mut Tiff, places: Vec<(u64, u64)>) -> Option<Vec<u8>> {
        places
            .into_iter()
            .filter_map(|(at, len)| jpeg_at(tiff, at, len))
            .max_by_key(|(pixels, bytes)| (*pixels, bytes.len()))
            .map(|(_, bytes)| bytes)
    }

    /// The EXIF orientation of a clockwise turn in degrees, the way CRW and X3F state it.
    fn from_degrees(degrees: i32) -> u16 {
        match degrees.rem_euclid(360) {
            90 => 6,
            180 => 3,
            270 => 8,
            _ => 1,
        }
    }

    pub fn read(path: &Path) -> Option<Found> {
        let mut tiff = Tiff::open(path)?;
        let head = tiff.bytes(0, 14)?;
        match &head[..4] {
            b"IIRO" | b"IIRS" => olympus(&mut tiff),
            b"MMOR" => {
                tiff.big_endian = true;
                olympus(&mut tiff)
            }
            b"\0MRM" => minolta(&mut tiff),
            b"FOVb" => sigma(&mut tiff),
            _ if &head[6..14] == b"HEAPCCDR" => canon_ciff(&mut tiff, &head),
            _ => None,
        }
    }

    /// Where the TIFF starting at `base` keeps its first directory, with that directory's orientation.
    fn first_ifd(tiff: &mut Tiff, base: u64) -> Option<(u64, u16)> {
        let ifd = base + tiff.u32_at(base + 4)? as u64;
        let orientation = find(&tiff.entries(ifd), ORIENTATION).map_or(1, |e| tiff.value(&e));
        Some((ifd, if (1..=8).contains(&orientation) { orientation as u16 } else { 1 }))
    }

    /// The JPEGs the directory chain from `ifd` points at, offsets counted from `base`.
    fn chain_jpegs(tiff: &mut Tiff, base: u64, mut ifd: u64) -> Vec<(u64, u64)> {
        let mut out = Vec::new();
        for _ in 0..MAX_IFDS {
            if ifd <= base {
                break;
            }
            let entries = tiff.entries(ifd);
            if let (Some(at), Some(len)) = (find(&entries, JPEG_OFFSET), find(&entries, JPEG_LENGTH)) {
                out.push((base + tiff.value(&at), tiff.value(&len)));
            }
            ifd = base + tiff.next_ifd(ifd);
        }
        out
    }

    /// Where the MakerNote of the TIFF at `base` starts.
    fn maker_note(tiff: &mut Tiff, base: u64, ifd: u64) -> Option<u64> {
        let exif = base + find(&tiff.entries(ifd), EXIF_IFD).map(|e| tiff.value(&e))?;
        let note = find(&tiff.entries(exif), MAKER_NOTE).filter(|e| e.count > 4)?;
        Some(base + tiff.u32_from(&note.field) as u64)
    }

    /// The preview tags Olympus and Minolta share: PreviewImageStart and Length (0x0088, 0x0089)
    /// and the JPEGs stored whole in a tag (0x0081, and the Olympus thumbnail in 0x0100).
    fn note_jpegs(tiff: &mut Tiff, entries: &[Entry], base: u64) -> Vec<(u64, u64)> {
        let mut out = Vec::new();
        if let (Some(at), Some(len)) = (find(entries, 0x0088), find(entries, 0x0089)) {
            out.push((base + tiff.value(&at), tiff.value(&len)));
        }
        for tag in [0x0081, 0x0100] {
            if let Some(e) = find(entries, tag).filter(|e| e.kind == UNDEFINED && e.count > 4) {
                out.push((base + tiff.u32_from(&e.field) as u64, e.count as u64));
            }
        }
        out
    }

    /// An ORF: the JPEGs its own directories point at and the ones its Olympus MakerNote names, the
    /// largest taken.
    fn olympus(tiff: &mut Tiff) -> Option<Found> {
        let (ifd0, orientation) = first_ifd(tiff, 0)?;
        let mut places = chain_jpegs(tiff, 0, ifd0);
        if let Some(note) = maker_note(tiff, 0, ifd0) {
            let outer = tiff.big_endian;
            places.extend(olympus_note(tiff, note));
            tiff.big_endian = outer;
        }
        Some(Found { jpeg: largest_of(tiff, places)?, orientation: Some(orientation) })
    }

    /// The newer Olympus MakerNotes count their offsets from their own start and state their own
    /// byte order; the oldest one counts from the TIFF's start.
    fn olympus_note(tiff: &mut Tiff, note: u64) -> Vec<(u64, u64)> {
        let Some(head) = tiff.bytes(note, 16) else {
            return Vec::new();
        };
        let (ifd, base) = if head.starts_with(b"OLYMPUS\0") {
            tiff.big_endian = &head[8..10] == b"MM";
            (note + 12, note)
        } else if head.starts_with(b"OM SYSTEM\0\0\0") {
            tiff.big_endian = &head[12..14] == b"MM";
            (note + 16, note)
        } else if head.starts_with(b"OLYMP\0") {
            (note + 8, 0)
        } else {
            return Vec::new();
        };
        let entries = tiff.entries(ifd);
        let mut out = note_jpegs(tiff, &entries, base);
        if let Some(settings) = find(&entries, 0x2020) {
            let settings = tiff.entries(base + tiff.u32_from(&settings.field) as u64);
            let valid = find(&settings, 0x0100).map_or(true, |e| tiff.value(&e) != 0);
            if let (true, Some(at), Some(len)) = (valid, find(&settings, 0x0101), find(&settings, 0x0102)) {
                out.push((base + tiff.value(&at), tiff.value(&len)));
            }
        }
        out
    }

    /// An MRW: blocks of a four-byte name and a big-endian length, the TTW block holding a TIFF whose
    /// Minolta MakerNote, a plain directory, names the preview with offsets from that TIFF's start.
    fn minolta(tiff: &mut Tiff) -> Option<Found> {
        tiff.big_endian = true;
        let end = 8 + tiff.u32_at(4)? as u64;
        let mut at = 8;
        for _ in 0..MAX_BLOCKS {
            if at + 8 > end {
                break;
            }
            let head = tiff.bytes(at, 8)?;
            if &head[..4] == b"\0TTW" {
                return minolta_ttw(tiff, at + 8);
            }
            at += 8 + tiff.u32_from(&head[4..8]) as u64;
        }
        None
    }

    fn minolta_ttw(tiff: &mut Tiff, base: u64) -> Option<Found> {
        tiff.big_endian = match tiff.bytes(base, 4)?.as_slice() {
            b"MM\0*" => true,
            b"II*\0" => false,
            _ => return None,
        };
        let (ifd0, orientation) = first_ifd(tiff, base)?;
        let mut places = chain_jpegs(tiff, base, ifd0);
        if let Some(note) = maker_note(tiff, base, ifd0) {
            let entries = tiff.entries(note);
            places.extend(note_jpegs(tiff, &entries, base));
        }
        Some(Found { jpeg: largest_of(tiff, places)?, orientation: Some(orientation) })
    }

    /// A CRW: a CIFF heap from the header's length to the end of the file, whose last four bytes say
    /// where its table of records is. Records of the two heap types are heaps themselves.
    fn canon_ciff(tiff: &mut Tiff, head: &[u8]) -> Option<Found> {
        tiff.big_endian = match &head[..2] {
            b"MM" => true,
            b"II" => false,
            _ => return None,
        };
        let start = tiff.u32_from(&head[2..6]) as u64;
        let mut ciff = Ciff::default();
        ciff.heap(tiff, start, tiff.len.checked_sub(start)?);
        let (at, len) = ciff.jpeg?;
        let (_, jpeg) = jpeg_at(tiff, at, len)?;
        Some(Found { jpeg, orientation: ciff.rotation.map(from_degrees) })
    }

    #[derive(Default)]
    struct Ciff {
        jpeg: Option<(u64, u64)>,
        rotation: Option<i32>,
        heaps: u32,
    }

    impl Ciff {
        fn heap(&mut self, tiff: &mut Tiff, start: u64, len: u64) {
            self.heaps += 1;
            if self.heaps > MAX_HEAPS || len < 6 {
                return;
            }
            let Some(table) = tiff.u32_at(start + len - 4).map(|t| start + t as u64) else {
                return;
            };
            let Some(count) = tiff.u16_at(table) else {
                return;
            };
            for i in 0..(count as u64).min(MAX_ENTRIES) {
                let Some(b) = tiff.bytes(table + 2 + i * 10, 10) else {
                    return;
                };
                let tag = tiff.u16_from(&b[0..2]);
                let size = tiff.u32_from(&b[2..6]) as u64;
                let at = start + tiff.u32_from(&b[6..10]) as u64;
                // A record whose value sits in the table entry itself, or one outside its heap.
                if tag & 0xC000 != 0 || at + size > start + len {
                    continue;
                }
                match (tag & 0x3800, tag & 0x3FFF) {
                    (0x2800 | 0x3000, _) => self.heap(tiff, at, size),
                    (_, CIFF_JPEG) => self.jpeg = Some((at, size)),
                    (_, CIFF_IMAGE_INFO) if size >= 16 => self.rotation = tiff.u32_at(at + 12).map(|r| r as i32),
                    _ => {}
                }
            }
        }
    }

    /// An X3F: its directory, named by the file's last four bytes, lists image sections, and the
    /// JPEG ones are its previews. Its header states the turn in degrees.
    fn sigma(tiff: &mut Tiff) -> Option<Found> {
        let version = tiff.u32_at(4)?;
        let degrees = tiff.u32_at(if version >= 0x0004_0000 { 48 } else { 36 })? as i32;
        let dir = tiff.u32_at(tiff.len.checked_sub(4)?)? as u64;
        if tiff.bytes(dir, 4)? != b"SECd" {
            return None;
        }
        let count = tiff.u32_at(dir + 8)? as u64;
        let mut places = Vec::new();
        for i in 0..count.min(MAX_ENTRIES) {
            let Some(e) = tiff.bytes(dir + 12 + i * 12, 12) else {
                break;
            };
            let (at, len) = (tiff.u32_from(&e[0..4]) as u64, tiff.u32_from(&e[4..8]) as u64);
            if !matches!(&e[8..12], b"IMA2" | b"IMAG") || len <= 28 {
                continue;
            }
            let Some(head) = tiff.bytes(at, 28) else {
                continue;
            };
            if &head[..4] == b"SECi" && tiff.u32_from(&head[12..16]) == X3F_JPEG {
                places.push((at + 28, len - 28));
            }
        }
        Some(Found { jpeg: largest_of(tiff, places)?, orientation: Some(from_degrees(degrees)) })
    }
}

/// What a DNG carries besides its raw data: the preview JPEG every DNG writer embeds, and
/// the size of the image itself.
///
/// A DNG is a TIFF. Its first directory usually holds a small thumbnail and points, through
/// SubIFDs, at the raw data and at larger previews; which one is which is told by the
/// NewSubfileType bit and the photometric interpretation. Only directories and their
/// entries are read, never the raw data, so a 60 MB file costs a few kilobytes of reads.
mod dng {
    use super::Tiff;
    use std::collections::HashSet;
    use std::path::Path;

    const NEW_SUBFILE_TYPE: u16 = 0x00FE;
    const IMAGE_WIDTH: u16 = 0x0100;
    const IMAGE_LENGTH: u16 = 0x0101;
    const COMPRESSION: u16 = 0x0103;
    const PHOTOMETRIC: u16 = 0x0106;
    const STRIP_OFFSETS: u16 = 0x0111;
    const ORIENTATION: u16 = 0x0112;
    const STRIP_BYTE_COUNTS: u16 = 0x0117;
    const SUB_IFDS: u16 = 0x014A;
    const JPEG_OFFSET: u16 = 0x0201;
    const JPEG_LENGTH: u16 = 0x0202;
    const DEFAULT_CROP_SIZE: u16 = 0xC620;

    /// Colour-filter-array and linear raw data. A DNG stores these JPEG-compressed too
    /// (lossless JPEG), and that is the one JPEG here that must never be taken as a picture.
    const RAW_PHOTOMETRICS: [u32; 2] = [32803, 34892];

    /// How many directories are read at most. A real DNG has a handful, and a loop or a
    /// hostile file must not keep this reading.
    const MAX_IFDS: usize = 32;
    /// The largest preview taken: far above any real one, far below memory trouble.
    const MAX_PREVIEW: u32 = 64 << 20;

    pub struct Dng {
        pub preview: Option<Vec<u8>>,
        /// The image's size as it is displayed, its orientation applied.
        pub size: Option<(u32, u32)>,
        pub orientation: u16,
    }

    #[derive(Default)]
    struct Ifd {
        subfile: u32,
        width: u32,
        height: u32,
        compression: u32,
        photometric: u32,
        strips: Vec<u32>,
        strip_counts: Vec<u32>,
        jpeg_offset: u32,
        jpeg_length: u32,
        crop: Option<(u32, u32)>,
        orientation: u32,
        sub_ifds: Vec<u32>,
    }

    impl Tiff {
        /// One entry's tag and its values as whole numbers: SHORT, LONG, IFD and RATIONAL
        /// (as numerator over denominator), which covers every tag read here. Anything else
        /// comes back empty and is ignored.
        fn entry(&mut self, at: u64) -> Option<(u16, Vec<u32>)> {
            let head = self.bytes(at, 8)?;
            let tag = self.u16_from(&head[0..2]);
            let size = match self.u16_from(&head[2..4]) {
                3 => 2,
                4 | 13 => 4,
                5 => 8,
                _ => return Some((tag, Vec::new())),
            };
            let count = self.u32_from(&head[4..8]) as usize;
            if count == 0 || count > 1024 {
                return Some((tag, Vec::new()));
            }
            let total = size * count;
            let from = if total <= 4 { at + 8 } else { self.u32_at(at + 8)? as u64 };
            let raw = self.bytes(from, total)?;
            let values = raw
                .chunks(size)
                .map(|c| match size {
                    2 => self.u16_from(c) as u32,
                    4 => self.u32_from(c),
                    _ => self.u32_from(&c[0..4]) / self.u32_from(&c[4..8]).max(1),
                })
                .collect();
            Some((tag, values))
        }

        /// One directory, and the offset of the next one in its chain.
        fn ifd(&mut self, at: u64) -> Option<(Ifd, u32)> {
            let count = self.u16_at(at)? as u64;
            if count > 512 {
                return None;
            }
            let mut ifd = Ifd::default();
            for i in 0..count {
                let Some((tag, values)) = self.entry(at + 2 + i * 12) else {
                    continue;
                };
                let first = values.first().copied().unwrap_or(0);
                match tag {
                    NEW_SUBFILE_TYPE => ifd.subfile = first,
                    IMAGE_WIDTH => ifd.width = first,
                    IMAGE_LENGTH => ifd.height = first,
                    COMPRESSION => ifd.compression = first,
                    PHOTOMETRIC => ifd.photometric = first,
                    STRIP_OFFSETS => ifd.strips = values,
                    STRIP_BYTE_COUNTS => ifd.strip_counts = values,
                    ORIENTATION => ifd.orientation = first,
                    SUB_IFDS => ifd.sub_ifds = values,
                    JPEG_OFFSET => ifd.jpeg_offset = first,
                    JPEG_LENGTH => ifd.jpeg_length = first,
                    DEFAULT_CROP_SIZE if values.len() == 2 => ifd.crop = Some((values[0], values[1])),
                    _ => {}
                }
            }
            let next = self.u32_at(at + 2 + count * 12).unwrap_or(0);
            Some((ifd, next))
        }
    }

    impl Ifd {
        /// Where this directory's picture sits, if it is a JPEG preview rather than raw data:
        /// the old-style JPEGInterchangeFormat pair, or a single JPEG-compressed strip.
        fn jpeg(&self) -> Option<(u32, u32)> {
            if RAW_PHOTOMETRICS.contains(&self.photometric) {
                return None;
            }
            if self.jpeg_offset > 0 && self.jpeg_length > 0 {
                return Some((self.jpeg_offset, self.jpeg_length));
            }
            let single = self.strips.len() == 1 && self.strip_counts.len() == 1;
            (matches!(self.compression, 6 | 7) && single).then(|| (self.strips[0], self.strip_counts[0]))
        }
    }

    pub fn read(path: &Path) -> Option<Dng> {
        let mut tiff = Tiff::open(path)?;
        tiff.big_endian = match tiff.bytes(0, 4)?.as_slice() {
            b"II*\0" => false,
            b"MM\0*" => true,
            _ => return None,
        };
        let first = tiff.u32_at(4)?;

        // The first directory's chain and every SubIFD under it, none of them twice.
        let mut pending = vec![first];
        let mut seen = HashSet::new();
        let mut ifds = Vec::new();
        while let Some(at) = pending.pop() {
            if at == 0 || ifds.len() >= MAX_IFDS || !seen.insert(at) {
                continue;
            }
            let Some((ifd, next)) = tiff.ifd(at as u64) else {
                continue;
            };
            pending.push(next);
            pending.extend(ifd.sub_ifds.iter().rev().copied());
            ifds.push(ifd);
        }
        let first = ifds.first()?;
        let orientation = Some(first.orientation).filter(|o| (1..=8).contains(o)).unwrap_or(1) as u16;

        // The image itself is the directory not marked as a reduced-resolution copy.
        let size = ifds
            .iter()
            .filter(|i| i.subfile & 1 == 0 && i.width > 0 && i.height > 0)
            .max_by_key(|i| i.width as u64 * i.height as u64)
            .map(|i| i.crop.filter(|&(w, h)| w > 0 && h > 0).unwrap_or((i.width, i.height)))
            // Orientations 5 to 8 all turn the picture a quarter, which swaps its edges.
            .map(|(w, h)| if orientation >= 5 { (h, w) } else { (w, h) });

        let preview = ifds
            .iter()
            .filter_map(|i| i.jpeg().map(|(at, n)| (i.width as u64 * i.height as u64, n, at)))
            .filter(|&(_, n, _)| n <= MAX_PREVIEW)
            .max()
            .and_then(|(_, n, at)| tiff.bytes(at as u64, n as usize))
            .filter(|jpeg| jpeg.starts_with(&[0xFF, 0xD8]));

        Some(Dng { preview, size, orientation })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A folder of its own under the temp folder, removed when the guard drops.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("pfp-raw-test-{tag}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A little-endian TIFF directory entry whose value fits its own four bytes.
    fn le_entry(tag: u16, kind: u16, count: u32, value: u32) -> Vec<u8> {
        [tag.to_le_bytes().as_slice(), &kind.to_le_bytes(), &count.to_le_bytes(), &value.to_le_bytes()].concat()
    }

    fn le_ifd(entries: &[Vec<u8>], next: u32) -> Vec<u8> {
        let mut out = (entries.len() as u16).to_le_bytes().to_vec();
        entries.iter().for_each(|e| out.extend_from_slice(e));
        out.extend_from_slice(&next.to_le_bytes());
        out
    }

    /// A DNG laid out the way real ones are: a small uncompressed thumbnail first, turned a
    /// quarter, pointing at the raw data (itself JPEG-compressed, as lossless DNGs are) and
    /// at a larger JPEG preview.
    fn synthetic_dng(raw: &[u8], preview: &[u8]) -> Vec<u8> {
        const SHORT: u16 = 3;
        const LONG: u16 = 4;
        let size = |entries: usize| (2 + entries * 12 + 4) as u32;
        let ifd0 = 8u32;
        let subs = ifd0 + size(7);
        let raw_ifd = subs + 8;
        let preview_ifd = raw_ifd + size(8);
        let raw_at = preview_ifd + size(7);
        let preview_at = raw_at + raw.len() as u32;

        let mut out = b"II*\0".to_vec();
        out.extend_from_slice(&ifd0.to_le_bytes());
        out.extend(le_ifd(
            &[
                le_entry(0x00FE, LONG, 1, 1),
                le_entry(0x0100, SHORT, 1, 256),
                le_entry(0x0101, SHORT, 1, 171),
                le_entry(0x0103, SHORT, 1, 1),
                le_entry(0x0106, SHORT, 1, 2),
                le_entry(0x0112, SHORT, 1, 6),
                le_entry(0x014A, LONG, 2, subs),
            ],
            0,
        ));
        out.extend_from_slice(&raw_ifd.to_le_bytes());
        out.extend_from_slice(&preview_ifd.to_le_bytes());
        out.extend(le_ifd(
            &[
                le_entry(0x00FE, LONG, 1, 0),
                le_entry(0x0100, LONG, 1, 4032),
                le_entry(0x0101, LONG, 1, 3024),
                le_entry(0x0103, SHORT, 1, 7),
                le_entry(0x0106, SHORT, 1, 32803),
                le_entry(0x0111, LONG, 1, raw_at),
                le_entry(0x0117, LONG, 1, raw.len() as u32),
                le_entry(0xC620, SHORT, 2, 4000 | (3000 << 16)),
            ],
            0,
        ));
        out.extend(le_ifd(
            &[
                le_entry(0x00FE, LONG, 1, 1),
                le_entry(0x0100, LONG, 1, 1024),
                le_entry(0x0101, LONG, 1, 768),
                le_entry(0x0103, SHORT, 1, 7),
                le_entry(0x0106, SHORT, 1, 6),
                le_entry(0x0111, LONG, 1, preview_at),
                le_entry(0x0117, LONG, 1, preview.len() as u32),
            ],
            0,
        ));
        assert_eq!(out.len() as u32, raw_at, "the fixture's own layout");
        out.extend_from_slice(raw);
        out.extend_from_slice(preview);
        out
    }

    #[test]
    fn a_dng_yields_its_largest_preview_never_its_raw_data() {
        // The raw data starts like a JPEG too (lossless JPEG), which is the trap.
        let raw = [&[0xFFu8, 0xD8][..], b"RAW SENSOR DATA", &[0xFF, 0xD9]].concat();
        let preview = [&[0xFFu8, 0xD8, 0xFF, 0xE0][..], b"THE PREVIEW", &[0xFF, 0xD9]].concat();
        let dir = TempDir::new("dng");
        let src = dir.0.join("shot.dng");
        std::fs::write(&src, synthetic_dng(&raw, &preview)).unwrap();

        let found = dng::read(&src).expect("a DNG");
        assert_eq!(found.preview.as_deref(), Some(preview.as_slice()));
        assert_eq!(found.orientation, 6);
        // The crop size, turned upright by the quarter turn.
        assert_eq!(found.size, Some((3000, 4000)));

        let dest = dir.0.join("frame.jpg");
        let (made, size) = write_jpeg(&src, "dng", &dest);
        assert!(made);
        assert_eq!(size, Some((3000, 4000)));
        assert_eq!(std::fs::read(&dest).unwrap(), with_orientation(&preview, 6));
    }

    #[test]
    fn a_file_that_holds_no_picture_is_no_raw_still() {
        let dir = TempDir::new("notraw");
        let src = dir.0.join("fake.dng");
        std::fs::write(&src, b"not a tiff and no jpeg in it").unwrap();
        assert!(dng::read(&src).is_none());
        assert_eq!(write_jpeg(&src, "dng", &dir.0.join("out.jpg")), (false, None));
        assert!(!dir.0.join("out.jpg").exists());
    }

    #[test]
    fn the_orientation_is_written_as_the_first_exif_segment() {
        let jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xD9];
        let out = with_orientation(&jpeg, 6);
        assert_eq!(&out[..4], &[0xFF, 0xD8, 0xFF, 0xE1]);
        assert_eq!(u16::from_be_bytes([out[4], out[5]]), 34, "the segment's own length");
        assert_eq!(&out[6..12], b"Exif\0\0");
        assert_eq!(&out[12..16], b"MM\0*");
        assert_eq!(&out[22..24], &[0x01, 0x12], "the Orientation tag");
        assert_eq!(u16::from_be_bytes([out[30], out[31]]), 6);
        assert_eq!(&out[38..], &jpeg[2..], "the picture follows untouched");
        // Upright or nonsense leaves the JPEG as it was.
        assert_eq!(with_orientation(&jpeg, 1), jpeg.to_vec());
        assert_eq!(with_orientation(&jpeg, 9), jpeg.to_vec());
    }

    #[test]
    fn the_orientation_written_is_the_one_read_back() {
        let jpeg = tiny_jpeg(0xC0, 64, 32, &[1]);
        assert_eq!(jpeg_orientation(&with_orientation(&jpeg, 6)), 6);
        assert_eq!(jpeg_orientation(&jpeg), 1);
    }

    #[test]
    fn a_previews_own_exif_is_taken_out_and_the_rest_kept() {
        let app0 = [0xFF, 0xE0, 0x00, 0x04, 0x01, 0x02];
        let exif = [&[0xFFu8, 0xE1, 0x00, 0x0A][..], b"Exif\0\0", &[0x4D, 0x4D]].concat();
        let xmp = [&[0xFFu8, 0xE1, 0x00, 0x06][..], b"http"].concat();
        let rest = [0xFF, 0xDB, 0x00, 0x02, 0xFF, 0xD9];
        let jpeg = [&[0xFFu8, 0xD8][..], &app0, &exif, &xmp, &rest].concat();
        assert_eq!(strip_exif(&jpeg), [&[0xFFu8, 0xD8][..], &app0, &xmp, &rest].concat());
    }

    /// A minimal JPEG of `width` x `height` with the given frame marker and some scan data.
    fn tiny_jpeg(sof: u8, width: u16, height: u16, scan: &[u8]) -> Vec<u8> {
        let mut out = vec![0xFF, 0xD8, 0xFF, 0xDB, 0x00, 0x03, 0x00];
        out.extend_from_slice(&[0xFF, sof, 0x00, 0x0B, 0x08]);
        out.extend_from_slice(&height.to_be_bytes());
        out.extend_from_slice(&width.to_be_bytes());
        out.extend_from_slice(&[0x01, 0x01, 0x11, 0x00]);
        out.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]);
        out.extend_from_slice(scan);
        out.extend_from_slice(&[0xFF, 0xD9]);
        out
    }

    #[test]
    fn the_largest_baseline_or_progressive_preview_is_taken_never_lossless_sensor_data() {
        let thumb = tiny_jpeg(0xC0, 160, 120, &[1, 2, 3]);
        let preview = tiny_jpeg(0xC2, 1616, 1080, &[0xFF, 0x00, 4, 0xFF, 0xD3, 5]);
        let sensor = tiny_jpeg(0xC3, 6000, 4000, &[9; 64]);
        let file = [b"FUJIFILMCCD-RAW ".as_slice(), &[0; 40], &thumb, &[7; 33], &sensor, &[0; 9], &preview, &[0; 5]].concat();
        let dir = TempDir::new("scan");
        let src = dir.0.join("shot.raf");
        std::fs::write(&src, &file).unwrap();

        let still = read(&src, "raf").expect("a preview");
        assert_eq!(still.jpeg, preview, "the progressive preview, whole, its EXIF untouched");
        assert_eq!(still.size, None);
    }

    #[test]
    fn a_tiff_like_raw_gets_its_first_directorys_orientation() {
        let preview = tiny_jpeg(0xC0, 640, 480, &[1, 2]);
        let mut file = b"IIRO".to_vec();
        file.extend_from_slice(&8u32.to_le_bytes());
        file.extend(le_ifd(&[le_entry(0x0112, 3, 1, 8)], 0));
        file.extend_from_slice(&preview);
        let dir = TempDir::new("orf");
        let src = dir.0.join("shot.orf");
        std::fs::write(&src, &file).unwrap();

        assert_eq!(read(&src, "orf").expect("a preview").jpeg, with_orientation(&preview, 8));
    }

    #[test]
    fn a_cr3_gets_the_orientation_of_its_first_metadata_box() {
        let preview = tiny_jpeg(0xC0, 640, 480, &[1, 2]);
        let mut tiff = b"II*\0".to_vec();
        tiff.extend_from_slice(&8u32.to_le_bytes());
        tiff.extend(le_ifd(&[le_entry(0x0112, 3, 1, 6)], 0));
        let mut file = [&0x18u32.to_be_bytes()[..], b"ftypcrx ", &[0; 12]].concat();
        file.extend_from_slice(&((tiff.len() + 8) as u32).to_be_bytes());
        file.extend_from_slice(b"CMT1");
        file.extend_from_slice(&tiff);
        file.extend_from_slice(&preview);
        let dir = TempDir::new("cr3");
        let src = dir.0.join("shot.cr3");
        std::fs::write(&src, &file).unwrap();

        assert_eq!(read(&src, "cr3").expect("a preview").jpeg, with_orientation(&preview, 6));
    }

    #[test]
    fn an_upright_raw_keeps_no_exif_of_its_preview() {
        let mut preview = vec![0xFF, 0xD8];
        preview.extend_from_slice(&[0xFF, 0xE1, 0x00, 0x08]);
        preview.extend_from_slice(b"Exif\0\0");
        preview.extend_from_slice(&tiny_jpeg(0xC0, 640, 480, &[1])[2..]);
        let mut file = b"II*\0".to_vec();
        file.extend_from_slice(&8u32.to_le_bytes());
        file.extend(le_ifd(&[le_entry(0x0112, 3, 1, 1)], 0));
        file.extend_from_slice(&preview);
        let dir = TempDir::new("upright");
        let src = dir.0.join("shot.nef");
        std::fs::write(&src, &file).unwrap();

        assert_eq!(read(&src, "nef").expect("a preview").jpeg, tiny_jpeg(0xC0, 640, 480, &[1]));
    }

    #[test]
    fn a_tiff_header_is_known_in_each_vendors_variant() {
        for head in [&b"II*\0"[..], b"MM\0*", b"IIRO", b"IIRS", b"MMOR", b"IIU\0"] {
            assert!(is_tiff_header(head), "{head:?}");
        }
        assert!(!is_tiff_header(b"FUJI"));
        assert!(!is_tiff_header(b"II"));
    }

    /// A big-endian TIFF directory entry whose value fits its own four bytes, a SHORT left-aligned.
    fn be_entry(tag: u16, kind: u16, count: u32, value: u32) -> Vec<u8> {
        let field = if kind == 3 { [(value as u16).to_be_bytes(), [0, 0]].concat() } else { value.to_be_bytes().to_vec() };
        [tag.to_be_bytes().as_slice(), &kind.to_be_bytes(), &count.to_be_bytes(), &field].concat()
    }

    fn be_ifd(entries: &[Vec<u8>], next: u32) -> Vec<u8> {
        let mut out = (entries.len() as u16).to_be_bytes().to_vec();
        entries.iter().for_each(|e| out.extend_from_slice(e));
        out.extend_from_slice(&next.to_be_bytes());
        out
    }

    fn ifd_size(entries: usize) -> u32 {
        (2 + entries * 12 + 4) as u32
    }

    fn written(tag: &str, name: &str, bytes: &[u8]) -> (TempDir, PathBuf) {
        let dir = TempDir::new(tag);
        let src = dir.0.join(name);
        std::fs::write(&src, bytes).unwrap();
        (dir, src)
    }

    /// A big-endian ORF whose own directories point only at a thumbnail, and whose newer-style
    /// Olympus MakerNote, little-endian with offsets from its own start, names the preview in its
    /// CameraSettings.
    fn synthetic_orf(thumb: &[u8], preview: &[u8], valid: u32) -> Vec<u8> {
        let ifd0 = 8;
        let ifd1 = ifd0 + ifd_size(2);
        let exif = ifd1 + ifd_size(2);
        let note = exif + ifd_size(1);
        let settings = 12 + ifd_size(1);
        let thumb_at = note + settings + ifd_size(3);
        let preview_at = thumb_at + thumb.len() as u32;
        let note_len = preview_at + preview.len() as u32 - note;

        let mut out = b"MMOR".to_vec();
        out.extend_from_slice(&ifd0.to_be_bytes());
        out.extend(be_ifd(&[be_entry(0x0112, 3, 1, 6), be_entry(0x8769, 4, 1, exif)], ifd1));
        out.extend(be_ifd(&[be_entry(0x0201, 4, 1, thumb_at), be_entry(0x0202, 4, 1, thumb.len() as u32)], 0));
        out.extend(be_ifd(&[be_entry(0x927C, 7, note_len, note)], 0));
        out.extend_from_slice(b"OLYMPUS\0II\x03\0");
        out.extend(le_ifd(&[le_entry(0x2020, 13, 1, settings)], 0));
        out.extend(le_ifd(
            &[le_entry(0x0100, 4, 1, valid), le_entry(0x0101, 4, 1, preview_at - note), le_entry(0x0102, 4, 1, preview.len() as u32)],
            0,
        ));
        assert_eq!(out.len() as u32, thumb_at, "the fixture's own layout");
        out.extend_from_slice(thumb);
        out.extend_from_slice(preview);
        out
    }

    #[test]
    fn an_orf_yields_the_preview_its_olympus_maker_note_names() {
        let thumb = tiny_jpeg(0xC0, 160, 120, &[1]);
        let preview = tiny_jpeg(0xC0, 3200, 2400, &[2, 3]);
        let (_dir, src) = written("orf-note", "shot.orf", &synthetic_orf(&thumb, &preview, 1));

        let found = vendor::read(&src).expect("an ORF");
        assert_eq!(found.jpeg, preview);
        assert_eq!(found.orientation, Some(6));
        assert_eq!(read(&src, "orf").expect("a preview").jpeg, with_orientation(&preview, 6));
    }

    #[test]
    fn a_larger_picture_the_search_finds_outranks_the_one_the_maker_note_names() {
        let thumb = tiny_jpeg(0xC0, 160, 120, &[1]);
        let preview = tiny_jpeg(0xC0, 3200, 2400, &[2, 3]);
        let (_dir, src) = written("orf-invalid", "shot.orf", &synthetic_orf(&thumb, &preview, 0));

        assert_eq!(vendor::read(&src).expect("an ORF").jpeg, thumb, "the preview marked not valid is not named");
        assert_eq!(read(&src, "orf").expect("a preview").jpeg, with_orientation(&preview, 6), "the search finds it, turned as the ORF says");
    }

    #[test]
    fn an_old_orf_maker_note_counts_its_offsets_from_the_tiff() {
        let preview = tiny_jpeg(0xC0, 1280, 960, &[4]);
        let ifd0 = 8;
        let exif = ifd0 + ifd_size(1);
        let note = exif + ifd_size(1);
        let preview_at = note + 8 + ifd_size(2);
        let mut file = b"IIRO".to_vec();
        file.extend_from_slice(&ifd0.to_le_bytes());
        file.extend(le_ifd(&[le_entry(0x8769, 4, 1, exif)], 0));
        file.extend(le_ifd(&[le_entry(0x927C, 7, 64, note)], 0));
        file.extend_from_slice(b"OLYMP\0\x01\0");
        file.extend(le_ifd(&[le_entry(0x0088, 4, 1, preview_at), le_entry(0x0089, 4, 1, preview.len() as u32)], 0));
        assert_eq!(file.len() as u32, preview_at, "the fixture's own layout");
        file.extend_from_slice(&preview);
        let (_dir, src) = written("orf-old", "shot.orf", &file);

        let found = vendor::read(&src).expect("an ORF");
        assert_eq!(found.jpeg, preview);
        assert_eq!(found.orientation, Some(1));
    }

    /// A CRW: the full-size JPEG and a thumbnail in the root heap, and the turn in the ImageInfo
    /// record of an ImageProps sub-heap.
    fn synthetic_crw(preview: &[u8], thumb: &[u8], degrees: i32) -> Vec<u8> {
        let mut heap = preview.to_vec();
        let thumb_at = heap.len() as u32;
        heap.extend_from_slice(thumb);
        let sub_at = heap.len() as u32;
        let mut sub = Vec::new();
        for value in [5184u32, 3456, 0x3F80_0000, degrees as u32, 12, 8, 0] {
            sub.extend_from_slice(&value.to_le_bytes());
        }
        sub.extend_from_slice(&1u16.to_le_bytes());
        sub.extend_from_slice(&[0x1810u16.to_le_bytes().as_slice(), &28u32.to_le_bytes(), &0u32.to_le_bytes()].concat());
        sub.extend_from_slice(&28u32.to_le_bytes());
        heap.extend_from_slice(&sub);
        let table = heap.len() as u32;
        let records = [(0x2007u16, preview.len() as u32, 0u32), (0x2008, thumb.len() as u32, thumb_at), (0x300A, sub.len() as u32, sub_at), (0x5817, 4, 0)];
        heap.extend_from_slice(&(records.len() as u16).to_le_bytes());
        for (tag, size, at) in records {
            heap.extend_from_slice(&[tag.to_le_bytes().as_slice(), &size.to_le_bytes(), &at.to_le_bytes()].concat());
        }
        heap.extend_from_slice(&table.to_le_bytes());
        [b"II".as_slice(), &26u32.to_le_bytes(), b"HEAPCCDR", &0x0001_0002u32.to_le_bytes(), &[0; 8], &heap].concat()
    }

    #[test]
    fn a_crw_yields_the_jpeg_of_its_ciff_record_turned_by_its_image_info() {
        let preview = tiny_jpeg(0xC0, 2048, 1360, &[5, 6]);
        let thumb = tiny_jpeg(0xC0, 160, 120, &[7]);
        let (_dir, src) = written("crw", "shot.crw", &synthetic_crw(&preview, &thumb, 270));

        let found = vendor::read(&src).expect("a CRW");
        assert_eq!(found.jpeg, preview);
        assert_eq!(found.orientation, Some(8));
        assert_eq!(read(&src, "crw").expect("a preview").jpeg, with_orientation(&preview, 8));
    }

    #[test]
    fn a_crw_heap_that_holds_itself_still_ends() {
        let preview = tiny_jpeg(0xC0, 640, 480, &[1]);
        let mut heap = preview.clone();
        let table = heap.len() as u32;
        let whole = table + 2 + 2 * 10 + 4;
        heap.extend_from_slice(&2u16.to_le_bytes());
        for (tag, size, at) in [(0x300Au16, whole, 0u32), (0x2007, preview.len() as u32, 0)] {
            heap.extend_from_slice(&[tag.to_le_bytes().as_slice(), &size.to_le_bytes(), &at.to_le_bytes()].concat());
        }
        heap.extend_from_slice(&table.to_le_bytes());
        let file = [b"II".as_slice(), &26u32.to_le_bytes(), b"HEAPCCDR", &[0; 12], &heap].concat();
        let (_dir, src) = written("crw-loop", "loop.crw", &file);

        let found = vendor::read(&src).expect("a CRW");
        assert_eq!(found.jpeg, preview);
        assert_eq!(found.orientation, None, "no ImageInfo, so the preview keeps its own");
    }

    #[test]
    fn an_mrw_yields_the_preview_its_ttw_maker_note_names_its_bad_first_byte_put_right() {
        let preview = tiny_jpeg(0xC0, 1600, 1200, &[8, 9]);
        let mut stored = preview.clone();
        stored[0] = 0x00;
        let exif = 8 + ifd_size(2);
        let note = exif + ifd_size(1);
        let preview_at = note + ifd_size(2);
        let mut tiff = b"MM\0*".to_vec();
        tiff.extend_from_slice(&8u32.to_be_bytes());
        tiff.extend(be_ifd(&[be_entry(0x0112, 3, 1, 3), be_entry(0x8769, 4, 1, exif)], 0));
        tiff.extend(be_ifd(&[be_entry(0x927C, 7, 64, note)], 0));
        tiff.extend(be_ifd(&[be_entry(0x0088, 4, 1, preview_at), be_entry(0x0089, 4, 1, stored.len() as u32)], 0));
        assert_eq!(tiff.len() as u32, preview_at, "the fixture's own layout");
        tiff.extend_from_slice(&stored);
        let blocks = [b"\0PRD".as_slice(), &8u32.to_be_bytes(), &[0; 8], b"\0TTW", &(tiff.len() as u32).to_be_bytes(), &tiff].concat();
        let file = [b"\0MRM".as_slice(), &(blocks.len() as u32).to_be_bytes(), &blocks, &[0; 32]].concat();
        let (_dir, src) = written("mrw", "shot.mrw", &file);

        assert_eq!(read(&src, "mrw").expect("a preview").jpeg, with_orientation(&preview, 3));
    }

    #[test]
    fn an_x3f_yields_its_largest_jpeg_image_section_turned_by_its_header() {
        let small = tiny_jpeg(0xC0, 320, 213, &[1]);
        let preview = tiny_jpeg(0xC0, 1536, 1024, &[2, 3]);
        let section = |format: u32, cols: u32, rows: u32, data: &[u8]| {
            [b"SECi".as_slice(), &0x0001_0000u32.to_le_bytes(), &2u32.to_le_bytes(), &format.to_le_bytes(), &cols.to_le_bytes(), &rows.to_le_bytes(), &0u32.to_le_bytes(), data]
                .concat()
        };
        let mut file = [b"FOVb".as_slice(), &0x0002_0003u32.to_le_bytes(), &[0; 28], &90u32.to_le_bytes()].concat();
        let mut entries = Vec::new();
        for (kind, data) in [
            (b"IMA2", section(3, 4000, 3000, &[0; 12])),
            (b"IMA2", section(18, 320, 213, &small)),
            (b"PROP", b"SECp".to_vec()),
            (b"IMA2", section(18, 1536, 1024, &preview)),
        ] {
            entries.push((file.len() as u32, data.len() as u32, kind));
            file.extend_from_slice(&data);
        }
        let dir = file.len() as u32;
        file.extend_from_slice(&[b"SECd".as_slice(), &0x0002_0000u32.to_le_bytes(), &(entries.len() as u32).to_le_bytes()].concat());
        for (at, len, kind) in entries {
            file.extend_from_slice(&[at.to_le_bytes().as_slice(), &len.to_le_bytes(), kind].concat());
        }
        file.extend_from_slice(&dir.to_le_bytes());
        let (_dir, src) = written("x3f", "shot.x3f", &file);

        let found = vendor::read(&src).expect("an X3F");
        assert_eq!(found.jpeg, preview);
        assert_eq!(found.orientation, Some(6));
    }

    #[test]
    fn a_raw_no_maker_structure_names_falls_back_to_the_search() {
        let preview = tiny_jpeg(0xC0, 640, 480, &[1, 2]);
        let mut file = b"IIRO".to_vec();
        file.extend_from_slice(&8u32.to_le_bytes());
        file.extend(le_ifd(&[le_entry(0x0112, 3, 1, 3)], 0));
        file.extend_from_slice(&preview);
        let (_dir, src) = written("orf-bare", "bare.orf", &file);

        assert!(vendor::read(&src).is_none());
        assert_eq!(read(&src, "orf").expect("a preview").jpeg, with_orientation(&preview, 3));
    }

    /// The camera samples in the folder `PFP_RAW_SAMPLES` names: each yields a whole JPEG of a real size.
    #[test]
    #[ignore = "needs a folder of camera RAWs named in PFP_RAW_SAMPLES"]
    fn real_raw_samples_each_yield_a_whole_preview() {
        let dir = std::env::var_os("PFP_RAW_SAMPLES").expect("PFP_RAW_SAMPLES");
        let mut seen = 0;
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            let ext = crate::local_file::extension_of(&path.to_string_lossy());
            if !crate::file_types::is_raw_extension(&ext) {
                continue;
            }
            let still = read(&path, &ext).unwrap_or_else(|| panic!("{ext}: no preview"));
            assert!(still.jpeg.starts_with(&[0xFF, 0xD8]) && still.jpeg.ends_with(&[0xFF, 0xD9]), "{ext}: not a whole JPEG");
            let size = imagesize::blob_size(&still.jpeg).unwrap_or_else(|_| panic!("{ext}: unreadable"));
            let orientation = exif::Reader::new()
                .read_from_container(&mut std::io::Cursor::new(&still.jpeg))
                .ok()
                .and_then(|m| m.get_field(exif::Tag::Orientation, exif::In::PRIMARY).and_then(|f| f.value.get_uint(0)));
            eprintln!("{ext}: {}x{} orientation {orientation:?} {} bytes", size.width, size.height, still.jpeg.len());
            assert!(size.width.max(size.height) >= 1000, "{ext}: only a thumbnail");
            seen += 1;
        }
        assert!(seen > 0, "no RAW in the folder");
    }
}
