//! What the Markdown preview asks the server for: highlighting of fenced
//! code blocks, and the bytes of local images. Images are read here, on the
//! machine of the workspace, so a preview works over SSH too.

use std::path::{Path, PathBuf};

use ropey::Rope;
use vstui_core::syntax::{Lang, Syntax};
use vstui_protocol::{HighlightParams, HighlightResult, PreviewImageParams, PreviewImageResult, RpcError, StyleSpan};

use crate::workspace_fs::base64;

/// Code longer than this is shown without colors: a hostile document must
/// not keep the server busy.
pub const MAX_HIGHLIGHT_BYTES: usize = 256 * 1024;
/// Images larger than this are not shown.
pub const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;
/// The image formats the UI can decode.
const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg"];

/// The language of a fence name: a VS Code id (`rust`) or a file
/// extension (`rs`).
fn fence_language(name: &str) -> Option<Lang> {
    let name = name.trim().to_ascii_lowercase();
    if name.is_empty() || name.contains(['/', '\\', '.']) {
        return None;
    }
    Lang::from_name(&name).or_else(|| Lang::from_path(Path::new(&format!("x.{name}"))))
}

/// Style spans for each line of `params.text`; none for an unknown
/// language or a text that is too long.
pub fn highlight(params: &HighlightParams) -> HighlightResult {
    let Some(lang) = fence_language(&params.language) else {
        return HighlightResult { lines: Vec::new() };
    };
    if params.text.len() > MAX_HIGHLIGHT_BYTES {
        return HighlightResult { lines: Vec::new() };
    }
    let text = Rope::from_str(&params.text);
    let syntax = Syntax::new(lang, &text);
    let lines = syntax
        .highlight(&text, 0..text.len_lines())
        .into_iter()
        .map(|ranges| ranges.into_iter().map(|r| StyleSpan { start: r.start as u32, end: r.end as u32, style: r.style.into() }).collect())
        .collect();
    HighlightResult { lines }
}

fn refused(message: String) -> RpcError {
    RpcError { code: RpcError::SERVER, message }
}

/// Whether `path` is in the folder `dir` (both canonical).
fn inside(dir: &Path, path: &Path) -> bool {
    path.starts_with(dir)
}

/// The bytes of a local image of a Markdown document. The image must be a
/// file of a known image format, no larger than `MAX_IMAGE_BYTES`, and
/// (after symlinks, of `root` too) inside the workspace folder `root` or
/// the document's own folder.
pub fn image(root: &Path, params: &PreviewImageParams) -> Result<PreviewImageResult, RpcError> {
    let path = PathBuf::from(&params.path);
    let ext = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
    if !IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        return Err(refused(format!("{}: not an image vstui can show", params.path)));
    }
    let real = path.canonicalize().map_err(|e| refused(format!("{}: {e}", params.path)))?;
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let document_dir = Path::new(&params.document).parent().and_then(|d| d.canonicalize().ok());
    let allowed = inside(&root, &real) || document_dir.is_some_and(|d| inside(&d, &real));
    if !allowed {
        return Err(refused(format!("{}: outside the workspace", params.path)));
    }
    let meta = std::fs::metadata(&real).map_err(|e| refused(format!("{}: {e}", params.path)))?;
    if !meta.is_file() {
        return Err(refused(format!("{}: not a file", params.path)));
    }
    if meta.len() > MAX_IMAGE_BYTES {
        return Err(refused(format!("{}: larger than {} MB", params.path, MAX_IMAGE_BYTES / 1024 / 1024)));
    }
    let bytes = std::fs::read(&real).map_err(|e| refused(format!("{}: {e}", params.path)))?;
    Ok(PreviewImageResult { data: base64::encode(&bytes) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spans(language: &str, text: &str) -> Vec<Vec<(String, String)>> {
        let result = highlight(&HighlightParams { language: language.into(), text: text.into() });
        result
            .lines
            .iter()
            .enumerate()
            .map(|(i, line)| {
                let chars: Vec<char> = text.lines().nth(i).unwrap_or("").chars().collect();
                line.iter().map(|s| (chars[s.start as usize..s.end as usize].iter().collect(), s.style.clone())).collect()
            })
            .collect()
    }

    #[test]
    fn fenced_code_is_highlighted_by_language_id_or_extension() {
        for name in ["rust", "rs", "RS"] {
            let lines = spans(name, "fn main() {}\nlet x = 1;\n");
            assert!(lines[0].contains(&("fn".into(), "keyword".into())), "{name}: {lines:?}");
            assert!(lines[1].contains(&("let".into(), "keyword".into())), "{name}: {lines:?}");
        }
        assert!(spans("ts", "const a = 1").first().is_some_and(|l| l.contains(&("const".into(), "keyword".into()))));
    }

    #[test]
    fn unknown_languages_and_long_code_have_no_colors() {
        assert!(highlight(&HighlightParams { language: "cobol".into(), text: "x".into() }).lines.is_empty());
        assert!(highlight(&HighlightParams { language: "../rs".into(), text: "fn a() {}".into() }).lines.is_empty());
        let long = "fn a() {}\n".repeat(MAX_HIGHLIGHT_BYTES / 10 + 1);
        assert!(highlight(&HighlightParams { language: "rust".into(), text: long }).lines.is_empty());
    }

    fn params(path: &Path, document: &Path) -> PreviewImageParams {
        PreviewImageParams { path: path.display().to_string(), document: document.display().to_string() }
    }

    #[test]
    fn images_inside_the_workspace_are_read() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir(root.join("img")).unwrap();
        std::fs::write(root.join("img/a.png"), [1u8, 2, 3]).unwrap();
        let result = image(&root, &params(&root.join("img/../img/a.png"), &root.join("README.md"))).unwrap();
        assert_eq!(base64::decode(&result.data).unwrap(), vec![1, 2, 3]);
    }

    #[test]
    fn images_next_to_a_document_outside_the_workspace_are_read() {
        let (ws, other) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let root = ws.path().canonicalize().unwrap();
        std::fs::write(other.path().join("b.PNG"), [9u8]).unwrap();
        let result = image(&root, &params(&other.path().join("b.PNG"), &other.path().join("doc.md"))).unwrap();
        assert_eq!(base64::decode(&result.data).unwrap(), vec![9]);
    }

    #[test]
    fn images_outside_the_workspace_or_through_symlinks_out_are_refused() {
        let (ws, other) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let root = ws.path().canonicalize().unwrap();
        std::fs::write(other.path().join("secret.png"), [1u8]).unwrap();
        let err = image(&root, &params(&other.path().join("secret.png"), &root.join("README.md"))).unwrap_err();
        assert!(err.message.contains("outside the workspace"), "{}", err.message);
        let err = image(&root, &params(&root.join("../").join(other.path().file_name().unwrap()).join("secret.png"), &root.join("a.md")));
        assert!(err.is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(other.path().join("secret.png"), root.join("link.png")).unwrap();
            let err = image(&root, &params(&root.join("link.png"), &root.join("README.md"))).unwrap_err();
            assert!(err.message.contains("outside the workspace"), "{}", err.message);
        }
    }

    #[test]
    fn svg_uses_the_same_workspace_boundary_as_raster_images() -> Result<(), std::io::Error> {
        let root = tempfile::tempdir()?;
        let other = tempfile::tempdir()?;
        let doc = root.path().join("a.md");
        for dir in [&root, &other] {
            std::fs::write(dir.path().join("logo.SVG"), "<svg/>")?;
        }
        let logo = image(root.path(), &params(&root.path().join("logo.SVG"), &doc)).expect("in-project SVG");
        assert_eq!(logo.data, base64::encode(b"<svg/>"));
        let err = image(root.path(), &params(&other.path().join("logo.SVG"), &doc)).expect_err("outside project");
        assert!(err.message.contains("outside the workspace"));
        Ok(())
    }

    #[test]
    fn only_image_files_of_a_bounded_size_are_read() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::write(root.join("notes.txt"), "x").unwrap();
        assert!(image(&root, &params(&root.join("notes.txt"), &root.join("a.md"))).unwrap_err().message.contains("not an image"));
        std::fs::create_dir(root.join("dir.png")).unwrap();
        assert!(image(&root, &params(&root.join("dir.png"), &root.join("a.md"))).unwrap_err().message.contains("not a file"));
        let big = std::fs::File::create(root.join("big.png")).unwrap();
        big.set_len(MAX_IMAGE_BYTES + 1).unwrap();
        assert!(image(&root, &params(&root.join("big.png"), &root.join("a.md"))).unwrap_err().message.contains("larger than"));
        assert!(image(&root, &params(&root.join("missing.png"), &root.join("a.md"))).is_err());
    }
}
