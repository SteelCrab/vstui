//! Image attachments and inline tool results. Neither can name a server file.
use std::io::Write;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use tempfile::{Builder, NamedTempFile};
use vstui_protocol::AgentEvent;

use super::{Format, Launch, Parsed};

const MAX_BYTES: usize = 5 * 1024 * 1024;
const MAX_TURN_BYTES: usize = 10 * 1024 * 1024;
const MAX_IMAGES: usize = 4;
const INVALID: &str = "Choose a PNG, JPEG, GIF or WebP image up to 5 MB.";

fn format(data: &[u8]) -> Result<&'static str, String> {
    match data {
        _ if data.len() < 20 || data.len() > MAX_BYTES => Err(INVALID.into()),
        _ if data.starts_with(b"\x89PNG\r\n\x1a\n") && &data[12..16] == b"IHDR" => Ok("png"),
        _ if data.starts_with(b"\xff\xd8\xff") => Ok("jpeg"),
        _ if data.starts_with(b"GIF89a") || data.starts_with(b"GIF87a") => Ok("gif"),
        _ if data.starts_with(b"RIFF") && &data[8..12] == b"WEBP" => Ok("webp"),
        _ => Err(INVALID.into()),
    }
}

/// Per-turn limits apply across all tool calls, including multiple blocks in one response.
#[derive(Default)]
pub(super) struct ToolImages {
    count: usize,
    bytes: usize,
}

impl ToolImages {
    pub fn collect(&mut self, content: &Value, out: &mut Vec<Parsed>) {
        let Some(blocks) = content.as_array() else { return };
        for block in blocks {
            if self.count == MAX_IMAGES || self.bytes == MAX_TURN_BYTES {
                break;
            }
            if block["type"] != "image" {
                continue;
            }
            let (data, mime) = match block.get("source") {
                Some(source) if source["type"] == "base64" => (&source["data"], &source["media_type"]),
                Some(_) => continue,
                None => (&block["data"], &block["mimeType"]),
            };
            if let (Some(data), Some(mime)) = (data.as_str(), mime.as_str())
                && let Some(image) = self.image(data, mime)
            {
                out.push(Parsed::Event(image));
            }
        }
    }

    fn image(&mut self, data: &str, mime: &str) -> Option<AgentEvent> {
        let budget = MAX_BYTES.min(MAX_TURN_BYTES - self.bytes);
        if !matches!(mime, "image/png" | "image/jpeg" | "image/gif" | "image/webp") || data.len() > budget.div_ceil(3) * 4 {
            return None;
        }
        let bytes = STANDARD.decode(data).ok()?;
        if bytes.len() > budget || mime.strip_prefix("image/")? != format(&bytes).ok()? {
            return None;
        }
        // Read dimensions only. The UI checks them again before decoding pixels.
        let imagesize::ImageSize { width, height } = imagesize::blob_size(&bytes).ok()?;
        if !(1..=16384).contains(&width) || !(1..=16384).contains(&height) || width * height > 4096 * 4096 {
            return None;
        }
        self.count += 1;
        self.bytes += bytes.len();
        Some(AgentEvent::Image { data: data.into(), mime_type: mime.into() })
    }
}

/// Return the turn's stdin and files to keep alive until Codex finishes.
pub(super) fn attach(
    launch: &mut Launch,
    prompt: String,
    images: Vec<String>,
) -> Result<(String, Vec<NamedTempFile>), String> {
    if images.is_empty() {
        return Ok((prompt, Vec::new()));
    }
    if images.len() > MAX_IMAGES {
        return Err("Attach up to 4 images.".into());
    }
    if !matches!(launch.format, Format::Claude | Format::Codex) {
        return Err("Images require Claude Code or Codex.".into());
    }
    let mut files = Vec::new();
    let mut content = Vec::new();
    for encoded in images {
        if encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
            return Err(INVALID.into());
        }
        let bytes = STANDARD.decode(&encoded).map_err(|_| INVALID)?;
        let ext = format(&bytes)?;
        if matches!(launch.format, Format::Codex) {
            let mut file = Builder::new()
                .suffix(&format!(".{ext}"))
                .tempfile()
                .map_err(|e| e.to_string())?;
            file.write_all(&bytes).map_err(|e| e.to_string())?;
            files.push(file);
        } else {
            let mut block = json!({"type":"image","source":{"type":"base64","media_type":format!("image/{ext}")}});
            block["source"]["data"] = Value::String(encoded);
            content.push(block);
        }
    }
    if !files.is_empty() {
        // Place -i after the subcommand and before --json so the last image
        // cannot consume the resume id or the stdin marker as another path.
        let at = launch.args.iter().position(|arg| arg == "--json").ok_or("Invalid Codex arguments.")?;
        let flags = files
            .iter()
            .flat_map(|file| ["-i".to_string(), file.path().to_string_lossy().into_owned()]);
        launch.args.splice(at..at, flags);
        return Ok((prompt, files));
    }
    launch
        .args
        .extend(["--input-format".into(), "stream-json".into()]);
    content.push(json!({"type":"text","text":prompt}));
    let mut input = json!({"type":"user","message":{"role":"user"}});
    input["message"]["content"] = Value::Array(content);
    Ok((format!("{input}\n"), files))
}

#[cfg(test)]
mod tests {
    use super::*;

    const WEBP: &str = "UklGRiYAAABXRUJQVlA4IBoAAAAwAQCdASoBAAEAAIAOJaQAA3AA/v9gGAAAAA==";
    const JPEG: &str = concat!(
        "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/",
        "2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAABAAEDASIAAhEBAxEB/8QAFQ",
        "ABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJVAA//Z"
    );

    #[test]
    fn tools_only_forward_matching_raster_results_and_share_a_turn_budget() {
        let mut images = ToolImages::default();
        let mut events = Vec::new();
        let blocks = json!([
            {"type":"image","data":"%%%","mimeType":"image/png"},
            {"type":"image","data":WEBP,"mimeType":"image/png"},
            {"type":"image","data":WEBP,"mimeType":"image/svg+xml"},
            {"type":"image","source":{"type":"url","url":"https://example.invalid/image.png"}},
            {"type":"image","data":"file:///tmp/image.png","mimeType":"image/png"},
            {"type":"text","data":WEBP,"mimeType":"image/webp"},
            {"type":"image","data":JPEG,"mimeType":"image/jpeg"},
            {"type":"image","data":WEBP,"mimeType":"image/webp"}
        ]);
        images.collect(&blocks, &mut events);
        assert_eq!(
            events,
            [
                Parsed::Event(AgentEvent::Image { data: JPEG.into(), mime_type: "image/jpeg".into() }),
                Parsed::Event(AgentEvent::Image { data: WEBP.into(), mime_type: "image/webp".into() }),
            ]
        );
        images.collect(&blocks, &mut events);
        images.collect(&blocks, &mut events);
        assert_eq!(events.len(), MAX_IMAGES);
    }

    #[test]
    fn images_reject_excessive_sizes_before_pixel_decoding() -> Result<(), base64::DecodeError> {
        let mut images = ToolImages::default();
        for (width, height) in [(0u32, 2u32), (1, 16385), (16385, 1), (4096, 4097), (u32::MAX, u32::MAX)] {
            let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
            png.extend(width.to_be_bytes());
            png.extend(height.to_be_bytes());
            assert!(images.image(&STANDARD.encode(png), "image/png").is_none());
        }
        assert!(images.image(&"a".repeat(MAX_BYTES.div_ceil(3) * 4 + 1), "image/jpeg").is_none());
        assert_eq!(images.bytes, 0);
        let size = STANDARD.decode(WEBP)?.len();
        images.bytes = MAX_TURN_BYTES - size + 1;
        assert!(images.image(WEBP, "image/webp").is_none());
        images.bytes -= 1;
        assert!(images.image(WEBP, "image/webp").is_some());
        assert_eq!(images.bytes, MAX_TURN_BYTES);
        Ok(())
    }
}
