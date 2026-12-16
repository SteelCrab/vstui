//! Search and replace across the workspace's files.

use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use vstui_core::search::{LineHit, Matcher};
use vstui_protocol::{FileMatches, LineMatch, WorkspaceSearchResult};

/// A search stops after this many matches.
pub const MAX_MATCHES: usize = 10_000;
/// Larger files are not searched.
pub const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
/// A file with a NUL byte this early is binary and is not searched.
const BINARY_PROBE: usize = 8 * 1024;
/// Files searched at once, spread over the threads. Files are taken in
/// order, batch by batch, so results stay in path order up to the limit.
const BATCH: usize = 256;

/// A file's text with LF line breaks, as an open buffer holds it, so a
/// query means the same in both (`$`, `.`, `\n`), and whether the file used
/// CRLF. `None` for a file that is too large, binary, not UTF-8 or unreadable.
pub fn read_text(path: &Path) -> Option<(String, bool)> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    if bytes[..bytes.len().min(BINARY_PROBE)].contains(&0) {
        return None;
    }
    let text = String::from_utf8(bytes).ok()?;
    Some(if text.contains("\r\n") { (text.replace("\r\n", "\n"), true) } else { (text, false) })
}

/// Searches `files`, paths relative to `root` in sorted order. A file in
/// `open` (by the same relative path) is searched in that text instead of
/// on disk. Past [`MAX_MATCHES`] the result is cut and marked truncated;
/// in the last batch the kept matches may then skip a file.
pub fn search(root: &Path, files: &[&str], open: &HashMap<String, String>, matcher: &Matcher) -> WorkspaceSearchResult {
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get());
    let mut out = Vec::new();
    let mut count = 0;
    let mut truncated = false;
    'batches: for batch in files.chunks(BATCH) {
        for (path, mut hits) in search_batch(root, batch, open, matcher, MAX_MATCHES - count + 1, threads) {
            let room = MAX_MATCHES - count;
            if hits.len() > room {
                hits.truncate(room);
                truncated = true;
            }
            count += hits.len();
            if !hits.is_empty() {
                out.push(FileMatches { path: path.to_string(), matches: hits.into_iter().map(line_match).collect() });
            }
            if truncated {
                break 'batches;
            }
        }
    }
    WorkspaceSearchResult { files: out, match_count: count as u32, truncated, error: None }
}

/// The files of `batch` with matches, in batch order. The threads stop
/// taking files once `limit` matches are found among them.
fn search_batch<'a>(
    root: &Path,
    batch: &[&'a str],
    open: &HashMap<String, String>,
    matcher: &Matcher,
    limit: usize,
    threads: usize,
) -> Vec<(&'a str, Vec<LineHit>)> {
    let found = AtomicUsize::new(0);
    let part = batch.len().div_ceil(threads.max(1)).max(1);
    std::thread::scope(|scope| {
        let workers: Vec<_> = batch
            .chunks(part)
            .map(|files| {
                let found = &found;
                scope.spawn(move || {
                    let mut out = Vec::new();
                    for &rel in files {
                        if found.load(Ordering::Relaxed) >= limit {
                            break;
                        }
                        let hits = match open.get(rel) {
                            Some(text) => matcher.line_hits(text, limit),
                            None => match read_text(&root.join(rel)) {
                                Some((text, _)) => matcher.line_hits(&text, limit),
                                None => continue,
                            },
                        };
                        if !hits.is_empty() {
                            found.fetch_add(hits.len(), Ordering::Relaxed);
                            out.push((rel, hits));
                        }
                    }
                    out
                })
            })
            .collect();
        workers.into_iter().flat_map(|w| w.join().unwrap_or_default()).collect()
    })
}

fn line_match(hit: LineHit) -> LineMatch {
    LineMatch {
        line: hit.line as u32,
        start: hit.start as u32,
        end: hit.end as u32,
        preview: hit.preview,
        preview_start: hit.preview_start as u32,
    }
}

/// Replaces every match in a file on disk and writes it back. A CRLF file
/// is written with CRLF line breaks, as the editor saves it. Returns how
/// many were replaced; a file that is not searched counts 0.
pub fn replace_file(path: &Path, matcher: &Matcher, replacement: &str) -> io::Result<usize> {
    let Some((text, crlf)) = read_text(path) else { return Ok(0) };
    let (new, count) = matcher.replace_str(&text, replacement);
    if count > 0 {
        std::fs::write(path, if crlf { new.replace('\n', "\r\n") } else { new })?;
    }
    Ok(count)
}
