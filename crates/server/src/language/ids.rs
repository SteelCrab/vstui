//! VS Code's language ids, from a file's name and `files.associations`.

use std::path::Path;

/// The language id of a file: the first matching association (patterns
/// with a `/` match the path relative to `root`, or the whole path; other
/// patterns match the file name), else by file name, else by extension.
/// `None` is plain text.
pub fn language_id(path: &Path, root: &Path, associations: &[(String, String)]) -> Option<String> {
    let name = path.file_name()?.to_string_lossy();
    let full = path.to_string_lossy().replace('\\', "/");
    let rel = path.strip_prefix(root).ok().map(|r| r.to_string_lossy().replace('\\', "/"));
    let matches = |pattern: &str| {
        let Ok(glob) = globset::GlobBuilder::new(pattern).literal_separator(true).build() else { return false };
        let glob = glob.compile_matcher();
        match pattern.contains('/') {
            true => glob.is_match(&full) || rel.as_deref().is_some_and(|r| glob.is_match(r)),
            false => glob.is_match(name.as_ref()),
        }
    };
    if let Some((_, id)) = associations.iter().find(|(pattern, _)| matches(pattern)) {
        return (id != "plaintext").then(|| id.clone());
    }
    by_name(&name, path).or_else(|| by_extension(&name)).map(String::from)
}

/// Files VS Code knows by name.
fn by_name(name: &str, path: &Path) -> Option<&'static str> {
    let in_settings_folder = path.parent().and_then(Path::file_name).is_some_and(|d| d == ".vscode" || d == ".vstui");
    if in_settings_folder && name.ends_with(".json") {
        return Some("jsonc");
    }
    Some(match name {
        "Dockerfile" | "Containerfile" => "dockerfile",
        "Makefile" | "makefile" | "GNUmakefile" => "makefile",
        "tsconfig.json" | "jsconfig.json" | ".eslintrc.json" | ".babelrc" | ".jshintrc" | "devcontainer.json" => "jsonc",
        ".bashrc" | ".bash_profile" | ".bash_login" | ".bash_logout" | ".profile" | ".zshrc" | ".zprofile" | ".zshenv" => "shellscript",
        "Gemfile" | "Rakefile" => "ruby",
        "Cargo.lock" => "toml",
        "CMakeLists.txt" => "cmake",
        ".gitignore" | ".dockerignore" => "ignore",
        _ => return None,
    })
}

/// VS Code's languages by file extension, case ignored.
const EXTENSIONS: &[(&str, &[&str])] = &[
    ("rust", &["rs"]),
    ("typescript", &["ts", "mts", "cts"]),
    ("typescriptreact", &["tsx"]),
    ("javascript", &["js", "mjs", "cjs", "es6"]),
    ("javascriptreact", &["jsx"]),
    ("json", &["json", "webmanifest", "jsonl"]),
    ("jsonc", &["jsonc", "code-workspace"]),
    ("python", &["py", "pyi", "pyw", "rpy"]),
    ("go", &["go"]),
    ("c", &["c", "i"]),
    ("cpp", &["cpp", "cc", "cxx", "c++", "hpp", "hh", "hxx", "h++", "h", "ii", "ino", "inl", "ipp", "ixx", "tpp", "txx"]),
    ("objective-c", &["m"]),
    ("objective-cpp", &["mm"]),
    ("csharp", &["cs", "csx"]),
    ("java", &["java", "jav"]),
    ("kotlin", &["kt", "kts"]),
    ("swift", &["swift"]),
    ("markdown", &["md", "mkd", "mdwn", "mdown", "markdown", "markdn", "mdtxt", "mdtext"]),
    ("shellscript", &["sh", "bash", "zsh", "ksh", "ebuild"]),
    ("powershell", &["ps1", "psm1", "psd1"]),
    ("bat", &["bat", "cmd"]),
    ("yaml", &["yaml", "yml"]),
    ("toml", &["toml"]),
    ("ini", &["ini", "cfg", "conf"]),
    ("html", &["html", "htm", "shtml", "xhtml"]),
    ("css", &["css"]),
    ("scss", &["scss"]),
    ("less", &["less"]),
    ("xml", &["xml", "xsd", "xsl", "xslt", "svg", "plist"]),
    ("ruby", &["rb", "rbx", "rjs", "gemspec", "rake", "ru", "erb"]),
    ("php", &["php", "phtml"]),
    ("perl", &["pl", "pm", "t"]),
    ("lua", &["lua"]),
    ("r", &["r"]),
    ("dart", &["dart"]),
    ("julia", &["jl"]),
    ("fsharp", &["fs", "fsi", "fsx"]),
    ("groovy", &["groovy", "gradle"]),
    ("clojure", &["clj", "cljs", "cljc", "edn"]),
    ("sql", &["sql"]),
    ("diff", &["diff", "patch", "rej"]),
    ("dockerfile", &["dockerfile"]),
    ("makefile", &["mk", "mak"]),
    ("latex", &["tex", "ltx"]),
    ("vb", &["vb"]),
];

fn by_extension(name: &str) -> Option<&'static str> {
    let (_, ext) = name.rsplit_once('.')?;
    let ext = ext.to_ascii_lowercase();
    EXTENSIONS.iter().find(|(_, exts)| exts.contains(&ext.as_str())).map(|(id, _)| *id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(path: &str) -> Option<String> {
        language_id(Path::new(path), Path::new("/w"), &[])
    }

    #[test]
    fn by_extension_and_file_name() {
        assert_eq!(id("/w/src/main.rs").as_deref(), Some("rust"));
        assert_eq!(id("/w/a.tsx").as_deref(), Some("typescriptreact"));
        assert_eq!(id("/w/a.jsx").as_deref(), Some("javascriptreact"));
        assert_eq!(id("/w/a.MTS").as_deref(), Some("typescript"));
        assert_eq!(id("/w/a.h").as_deref(), Some("cpp"));
        assert_eq!(id("/w/a.c").as_deref(), Some("c"));
        assert_eq!(id("/w/a.yml").as_deref(), Some("yaml"));
        assert_eq!(id("/w/Dockerfile").as_deref(), Some("dockerfile"));
        assert_eq!(id("/w/Makefile").as_deref(), Some("makefile"));
        assert_eq!(id("/w/tsconfig.json").as_deref(), Some("jsonc"));
        assert_eq!(id("/w/.vscode/settings.json").as_deref(), Some("jsonc"));
        assert_eq!(id("/w/package.json").as_deref(), Some("json"));
        assert_eq!(id("/w/.bashrc").as_deref(), Some("shellscript"));
        assert_eq!(id("/w/notes.txt"), None);
        assert_eq!(id("/w/LICENSE"), None);
    }

    #[test]
    fn associations_come_first() {
        let assoc = |pairs: &[(&str, &str)]| pairs.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
        let a = assoc(&[("*.inc", "cpp"), ("special/*.rs", "plaintext"), ("**/gen/*.txt", "rust")]);
        let id = |p: &str| language_id(Path::new(p), Path::new("/w"), &a);
        assert_eq!(id("/w/x/y.inc").as_deref(), Some("cpp"));
        assert_eq!(id("/w/special/a.rs"), None);
        assert_eq!(id("/w/other/special/a.rs").as_deref(), Some("rust"));
        assert_eq!(id("/w/deep/gen/a.txt").as_deref(), Some("rust"));
    }
}
