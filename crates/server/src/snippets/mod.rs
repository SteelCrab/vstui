//! Snippets: the user's, the workspace's and extensions' snippet files,
//! offered as completions and by Insert Snippet, inserted in snippet mode.

mod env;
mod load;

use std::path::{Path, PathBuf};

use vstui_core::document::Document;
use vstui_protocol::{
    CompletionEntry, CompletionResult, ContributedSnippets, SnippetFileTarget, SnippetInfo, SnippetsInsertParams, SnippetsListResult,
};

pub use env::env;
use load::Definition;

/// LSP's `CompletionItemKind.Snippet`.
const SNIPPET_KIND: u32 = 15;

/// Extensions' snippet files; the user's and the workspace's are read when
/// asked for, so edits to them count at once.
#[derive(Default)]
pub struct Snippets {
    contributed: Vec<ContributedSnippets>,
}

impl Snippets {
    /// Sets the snippet files of the enabled extensions.
    pub fn contribute(&mut self, files: Vec<ContributedSnippets>) {
        self.contributed = files;
    }

    /// The snippets for a language, the user's first, then the
    /// workspace's, then extensions'; and the files that could not be read.
    fn load(&self, config_dir: Option<&Path>, root: &Path, language: Option<&str>) -> (Vec<Definition>, Vec<String>) {
        let mut defs = Vec::new();
        let mut errors = Vec::new();
        let mut read = |path: &Path, language: Option<&str>, source: &str| {
            let text = match std::fs::read_to_string(path) {
                Ok(text) => text,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
                Err(e) => return errors.push(format!("{}: {e}", path.display())),
            };
            match load::parse(&text, language, source) {
                Ok(found) => defs.extend(found),
                Err(e) => errors.push(format!("{}:{e}", path.display())),
            }
        };
        if let Some(dir) = config_dir.map(|d| d.join("snippets")) {
            if let Some(language) = language {
                read(&dir.join(format!("{language}.json")), Some(language), "User");
            }
            for path in files_with_extension(&dir, "code-snippets") {
                read(&path, None, "User");
            }
        }
        for path in files_with_extension(&root.join(".vscode"), "code-snippets") {
            read(&path, None, "Workspace");
        }
        for file in &self.contributed {
            match load::parse(&file.text, file.language.as_deref(), &file.extension) {
                Ok(found) => defs.extend(found),
                Err(e) => errors.push(format!("{} snippets:{e}", file.extension)),
            }
        }
        defs.retain(|d| d.applies_to(language));
        (defs, errors)
    }

    /// Every snippet for the buffer's language, for Insert Snippet.
    pub fn list(&self, config_dir: Option<&Path>, root: &Path, doc: &Document) -> SnippetsListResult {
        let (defs, errors) = self.load(config_dir, root, doc.language_id());
        let snippets = defs
            .into_iter()
            .map(|d| SnippetInfo { name: d.name, prefixes: d.prefixes, body: d.body, description: d.description, source: d.source })
            .collect();
        SnippetsListResult { snippets, errors }
    }

    /// The snippets as completions of the word before the cursor: one item
    /// per prefix.
    pub fn completion(&self, config_dir: Option<&Path>, root: &Path, doc: &Document) -> CompletionResult {
        let (defs, _) = self.load(config_dir, root, doc.language_id());
        let text = doc.buffer().text();
        let head = doc.buffer().primary().head;
        let prefix = text.slice(word_start(doc, head)..head).to_string();
        let items = defs
            .iter()
            .flat_map(|d| d.prefixes.iter().map(move |p| (d, p)))
            .map(|(d, prefix)| CompletionEntry {
                label: prefix.clone(),
                kind: SNIPPET_KIND,
                detail: Some(if d.description.is_empty() { d.name.clone() } else { d.description.clone() }),
                documentation: Some(crate::language::plain_snippet(&d.body)),
                filter_text: prefix.clone(),
                sort_text: prefix.clone(),
                insert_text: crate::language::plain_snippet(&d.body),
                snippet: Some(d.body.clone()),
                preselect: false,
            })
            .collect();
        CompletionResult { result_id: 0, items, is_incomplete: false, prefix }
    }
}

/// Inserts a snippet over the selection, or over the word before the
/// cursor, in snippet mode.
pub fn insert(doc: &mut Document, p: &SnippetsInsertParams, root: &Path) {
    let selection = doc.buffer().primary();
    let range = match p.replace_word {
        true => word_start(doc, selection.head)..selection.head,
        false => selection.start()..selection.end(),
    };
    let env = env(Some(root), p.clipboard.clone(), doc.language_id());
    doc.insert_snippet(range, &p.snippet, &env);
}

/// The start of the word (letters, digits, `_`) that ends at `pos`.
fn word_start(doc: &Document, pos: usize) -> usize {
    let text = doc.buffer().text();
    let mut start = pos;
    while start > 0 {
        let c = text.char(start - 1);
        if !(c.is_alphanumeric() || c == '_') {
            break;
        }
        start -= 1;
    }
    start
}

/// The files with an extension in a folder, by name; none when it is
/// missing.
fn files_with_extension(dir: &Path, extension: &str) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut paths: Vec<PathBuf> =
        entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == extension) && p.is_file()).collect();
    paths.sort();
    paths
}

/// The snippet file Configure User Snippets opens; it is created with an
/// example in comments when missing.
pub fn file(config_dir: Option<&Path>, root: &Path, target: &SnippetFileTarget) -> Result<PathBuf, String> {
    let user = || config_dir.map(|d| d.join("snippets")).ok_or_else(|| "There is no user settings folder.".to_string());
    let (path, scope) = match target {
        SnippetFileTarget::Language { language_id } => (user()?.join(format!("{}.json", file_name(language_id)?)), Scope::Language(language_id)),
        SnippetFileTarget::Global { name } => (user()?.join(format!("{}.code-snippets", file_name(name)?)), Scope::Global),
        SnippetFileTarget::Workspace { name } => (root.join(".vscode").join(format!("{}.code-snippets", file_name(name)?)), Scope::Workspace),
    };
    if !path.exists() {
        crate::write_file(&path, &template(scope))?;
    }
    Ok(path)
}

/// A name that can be a file name.
fn file_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\']) {
        return Err(format!("\"{name}\" cannot be a snippet file name."));
    }
    Ok(name)
}

/// Whom a new snippet file is for.
enum Scope<'a> {
    Language(&'a str),
    Global,
    Workspace,
}

/// The text of a new snippet file, as VS Code writes it.
fn template(scope: Scope) -> String {
    const SCOPE_LINE: &str = "\n\t// \t\"scope\": \"javascript,typescript\",";
    let (what, scope) = match scope {
        Scope::Language(id) => (id.to_string(), ""),
        Scope::Global => ("every language (\"scope\" names some)".to_string(), SCOPE_LINE),
        Scope::Workspace => ("this workspace (\"scope\" names the languages)".to_string(), SCOPE_LINE),
    };
    format!(
        "{{\n\t// Place your snippets for {what} here. Each snippet has a name, a prefix, a body and\n\t// a description. Typing the prefix offers the snippet; Tab or Enter inserts its body.\n\t// $1, $2 are tab stops, $0 is the final cursor position, and ${{1:label}} is a\n\t// placeholder. Placeholders with the same number are edited together.\n\t// Example:\n\t// \"Print to console\": {{{scope}\n\t// \t\"prefix\": \"log\",\n\t// \t\"body\": [\n\t// \t\t\"console.log('$1');\",\n\t// \t\t\"$2\"\n\t// \t],\n\t// \t\"description\": \"Log output to console\"\n\t// }}\n}}\n"
    )
}

#[cfg(test)]
mod tests;
