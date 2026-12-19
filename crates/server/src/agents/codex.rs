//! Codex's `exec --json` events, one JSON object per line.

use std::path::PathBuf;

use serde_json::Value;
use vstui_protocol::AgentEvent;

use super::rollout::SessionLog;
use super::{Paragraphs, Parsed, shown_path, usage};

/// Reads the lines of one turn.
pub struct CodexParser {
    root: PathBuf,
    text: Paragraphs,
    images: super::images::ToolImages,
    subagents: super::subagents::Subagents,
    thread: Option<String>,
    context_seen: bool,
    turn_total: Option<Parsed>,
}

impl CodexParser {
    pub fn new(root: PathBuf) -> Self {
        Self { root, text: Paragraphs::default(), images: Default::default(), subagents: Default::default(), thread: None, context_seen: false, turn_total: None }
    }

    /// Wait for the CLI to finish flushing the session before using a turn total.
    pub fn finish(self, log: Option<&SessionLog>) -> Option<Parsed> {
        let total = self.turn_total?;
        let context = log.and_then(|log| log.context(self.thread.as_deref()?));
        Some(context.unwrap_or(total))
    }

    fn usage(&mut self, usage: Option<Parsed>) -> Vec<Parsed> {
        match usage {
            Some(total @ Parsed::Event(AgentEvent::Usage { turn_only: true, .. })) => {
                if !self.context_seen {
                    self.turn_total = Some(total);
                }
                vec![]
            }
            Some(context) => {
                self.context_seen = true;
                self.turn_total = None;
                vec![context]
            }
            None => vec![],
        }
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
            (Some("thread.started"), _) => {
                let thread = str_at(&v, "thread_id");
                self.thread = Some(thread.clone());
                vec![Parsed::Session(thread)]
            }
            (Some("token_count"), _) => self.usage(usage::codex_context(&v["info"])),
            (Some("event_msg"), _) if v["payload"]["type"] == "token_count" => self.usage(usage::codex_context(&v["payload"]["info"])),
            (Some("turn.completed"), _) => self.usage(usage::codex(&v["usage"])),
            (Some("error"), _) => vec![error(str_at(&v, "message"))],
            (Some("turn.failed"), _) => vec![error(str_at(&v["error"], "message"))],
            (Some("item.completed"), Some("agent_message")) => {
                self.text.new_message();
                self.text.add(&str_at(item, "text")).into_iter().collect()
            }
            (Some("item.started"), Some("command_execution")) => {
                vec![self.tool("Run", str_at(item, "command"))]
            }
            (Some("item.started" | "item.updated" | "item.completed"), Some("collab_tool_call")) => self.subagents.codex(item),
            (Some("item.completed"), Some("sub_agent_activity")) => self.subagents.codex_activity(item),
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
        let mut events: Vec<_> = lines.iter().flat_map(|l| parser.line(l)).collect();
        events.extend(parser.finish(None));
        events
    }

    #[test]
    fn collaboration_tracks_each_receiver_and_skips_unknown_or_private_fields() {
        use vstui_protocol::SubagentStatus::*;
        let events = parse(&[
            r#"{"type":"item.completed","item":{"type":"collab_tool_call","tool":"spawn_agent","receiver_thread_ids":["one","two","bad\nid","parent"],"sender_thread_id":"parent","status":"completed","prompt":"private"}}"#,
            r#"{"type":"item.updated","item":{"type":"collab_tool_call","tool":"wait","agents_states":{"one":{"status":"running"},"two":{"status":"errored","message":"private"},"other":{"status":"unknown"}}}}"#,
            r#"{"type":"item.completed","item":{"type":"collab_tool_call","tool":"close_agent","receiver_thread_ids":["one"],"status":"completed"}}"#,
            r#"{"type":"item.completed","item":{"type":"collab_tool_call","tool":"resume_agent","receiver_thread_ids":["one"],"status":"completed"}}"#,
            r#"{"type":"item.completed","item":{"type":"collab_tool_call","tool":"wait","agents_states":{"one":{"status":"completed"}}}}"#,
        ]);
        let event = |id: &str, status| Parsed::Event(AgentEvent::Subagent { id: id.into(), label: String::new(), status });
        assert_eq!(events, [event("one", Running), event("two", Running), event("two", Failed), event("one", Stopped), event("one", Running), event("one", Completed)]);
    }

    #[test]
    fn v2_activity_with_no_target_never_guesses_which_child_finished() {
        use vstui_protocol::SubagentStatus::*;
        let event = |id: &str, status| Parsed::Event(AgentEvent::Subagent { id: id.into(), label: String::new(), status });
        let mut parser = CodexParser::new(PathBuf::new());
        let started = r#"{"type":"item.started","item":{"type":"collab_tool_call","tool":"spawn_agent","receiver_thread_ids":["one","two"],"status":"in_progress"}}"#;
        let first = r#"{"type":"item.completed","item":{"id":"item_1","type":"sub_agent_activity","kind":"completed"}}"#;
        let second = r#"{"type":"item.completed","item":{"id":"item_2","type":"sub_agent_activity","kind":"completed"}}"#;
        assert_eq!(parser.line(started), [event("one", Running), event("two", Running)]);
        assert!(parser.line(first).is_empty());
        assert!(parser.line(first).is_empty());
        assert_eq!(parser.line(second), [event("one", Completed), event("two", Completed)]);
        let interrupted = r#"{"type":"item.completed","item":{"id":"item_2","type":"sub_agent_activity","kind":"interrupted"}}"#;
        assert_eq!(parse(&[started, first, interrupted]), [event("one", Running), event("two", Running)]);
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
    fn explicit_context_wins_over_turn_totals_in_either_order() {
        let total = r#"{"type":"turn.completed","usage":{"input_tokens":48,"output_tokens":2}}"#;
        let actual = Parsed::Event(AgentEvent::Usage { used: 12, limit: Some(100), turn_only: false });
        for line in [
            r#"{"type":"token_count","info":{"last_token_usage":{"total_tokens":12},"model_context_window":100}}"#,
            r#"{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":10,"cached_input_tokens":6,"output_tokens":2},"model_context_window":100}}}"#,
            r#"{"type":"turn.completed","usage":{"last_token_usage":{"total_tokens":12},"model_context_window":100}}"#,
        ] {
            assert_eq!(parse(&[total, line]), std::slice::from_ref(&actual));
            assert_eq!(parse(&[line, total]), std::slice::from_ref(&actual));
        }
        let invalid = r#"{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":700}}}}"#;
        assert_eq!(parse(&[invalid, total]), [Parsed::Event(AgentEvent::Usage { used: 50, limit: None, turn_only: true })]);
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
