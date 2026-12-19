//! Codex's `exec --json` events, one JSON object per line.

use std::path::PathBuf;

use serde_json::Value;
use vstui_protocol::AgentEvent;

use super::{Paragraphs, Parsed, shown_path};

/// Reads the lines of one turn.
pub struct CodexParser {
    root: PathBuf,
    text: Paragraphs,
    images: super::images::ToolImages,
}

impl CodexParser {
    pub fn new(root: PathBuf) -> Self {
        Self { root, text: Paragraphs::default(), images: Default::default() }
    }

    /// What one event says. A command shows when it starts, a file change
    /// and a message when they are done; reasoning and plans are not shown.
    pub fn line(&mut self, line: &str) -> Vec<Parsed> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        let str_at = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let item = &v["item"];
        match (v.get("type").and_then(Value::as_str), item.get("type").and_then(Value::as_str)) {
            (Some("thread.started"), _) => vec![Parsed::Session(str_at(&v, "thread_id"))],
            (Some("turn.completed"), _) => super::usage::codex(&v["usage"]).into_iter().collect(),
            (Some("error"), _) => vec![error(str_at(&v, "message"))],
            (Some("turn.failed"), _) => vec![error(str_at(&v["error"], "message"))],
            (Some("item.completed"), Some("agent_message")) => {
                self.text.new_message();
                self.text.add(&str_at(item, "text")).into_iter().collect()
            }
            (Some("item.started"), Some("command_execution")) => {
                vec![self.tool("Run", str_at(item, "command"))]
            }
            (Some("item.started"), Some("mcp_tool_call")) => {
                vec![self.tool("MCP", format!("{}.{}", str_at(item, "server"), str_at(item, "tool")))]
            }
            (Some("item.completed"), Some("mcp_tool_call")) => {
                let mut out = Vec::new();
                self.images.collect(&item["result"]["content"], &mut out);
                out
            }
            (Some("item.started"), Some("web_search")) => {
                vec![self.tool("Search", str_at(item, "query"))]
            }
            (Some("item.completed"), Some("file_change")) => {
                let changes = item.get("changes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
                changes
                    .iter()
                    .map(|c| {
                        let name = match c["kind"].as_str() {
                            Some("add") => "Add",
                            Some("delete") => "Delete",
                            _ => "Edit",
                        };
                        let path = shown_path(&self.root, &str_at(c, "path"));
                        self.tool(name, path)
                    })
                    .collect()
            }
            _ => Vec::new(),
        }
    }

    fn tool(&mut self, name: &str, detail: String) -> Parsed {
        self.text.tool();
        Parsed::Event(AgentEvent::Tool { name: name.into(), detail })
    }
}

fn error(message: String) -> Parsed {
    Parsed::Event(AgentEvent::Error { message })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(s: &str) -> Parsed {
        Parsed::Event(AgentEvent::Text { text: s.into() })
    }

    fn tool(name: &str, detail: &str) -> Parsed {
        Parsed::Event(AgentEvent::Tool { name: name.into(), detail: detail.into() })
    }

    fn error(message: &str) -> Parsed {
        Parsed::Event(AgentEvent::Error { message: message.into() })
    }

    fn parse(lines: &[&str]) -> Vec<Parsed> {
        let mut parser = CodexParser::new(PathBuf::from("/work"));
        lines.iter().flat_map(|l| parser.line(l)).collect()
    }

    #[test]
    fn a_turn_with_a_command_a_file_change_and_messages() {
        let lines = [
            r#"{"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}"#,
            r#"{"type":"turn.started"}"#,
            r#"{"type":"item.completed","item":{"id":"item_0","type":"reasoning","text":"**Looking at files**"}}"#,
            r#"{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"Let me look."}}"#,
            r#"{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"First the tests."}}"#,
            r#"{"type":"item.started","item":{"id":"item_3","type":"command_execution","command":"bash -lc ls","aggregated_output":"","exit_code":null,"status":"in_progress"}}"#,
            r#"{"type":"item.completed","item":{"id":"item_3","type":"command_execution","command":"bash -lc ls","aggregated_output":"a.rs\n","exit_code":0,"status":"completed"}}"#,
            r#"{"type":"item.completed","item":{"id":"item_4","type":"file_change","changes":[{"path":"/work/src/a.rs","kind":"update"},{"path":"/work/new.rs","kind":"add"},{"path":"/work/old.rs","kind":"delete"}],"status":"completed"}}"#,
            r#"{"type":"item.completed","item":{"id":"item_5","type":"agent_message","text":"Done."}}"#,
            r#"{"type":"item.started","item":{"id":"item_6","type":"mcp_tool_call","server":"docs","tool":"search","status":"in_progress"}}"#,
            r#"{"type":"item.started","item":{"id":"item_7","type":"web_search","query":"rust mpsc"}}"#,
            r#"{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122}}"#,
        ];
        assert_eq!(
            parse(&lines),
            [
                Parsed::Session("0199a213-81c0-7800-8aa1-bbab2a035a53".into()),
                text("Let me look."),
                text("\n\nFirst the tests."),
                tool("Run", "bash -lc ls"),
                tool("Edit", "src/a.rs"),
                tool("Add", "new.rs"),
                tool("Delete", "old.rs"),
                text("Done."),
                tool("MCP", "docs.search"),
                tool("Search", "rust mpsc"),
                Parsed::Event(AgentEvent::Usage { used: 24885, limit: None, turn_only: true }),
            ]
        );
    }

    #[test]
    fn failures_are_errors() {
        let lines = [
            r#"{"type":"error","message":"stream disconnected before completion"}"#,
            r#"{"type":"turn.failed","error":{"message":"unexpected status 401 Unauthorized"}}"#,
            "plain text is ignored",
        ];
        assert_eq!(parse(&lines), [error("stream disconnected before completion"), error("unexpected status 401 Unauthorized")]);
    }
}
