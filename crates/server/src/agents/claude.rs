//! Claude Code's `--output-format stream-json` lines.

use std::path::{Path, PathBuf};

use serde_json::Value;
use vstui_protocol::AgentEvent;

use super::{Paragraphs, Parsed, shown_path};

/// Reads the lines of one turn.
pub struct ClaudeParser {
    root: PathBuf,
    /// The current message's text came as deltas: its full text, which
    /// follows, is not shown again.
    streamed: bool,
    /// The id of the current message, to see a new one that comes whole.
    message_id: Option<String>,
    text: Paragraphs,
}

impl ClaudeParser {
    pub fn new(root: PathBuf) -> Self {
        Self { root, streamed: false, message_id: None, text: Paragraphs::default() }
    }

    /// What one line says. Lines that are not JSON, or of kinds the view
    /// does not show, give nothing.
    pub fn line(&mut self, line: &str) -> Vec<Parsed> {
        let Ok(v) = serde_json::from_str::<Value>(line) else { return Vec::new() };
        let str_of = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(String::from);
        match v.get("type").and_then(Value::as_str) {
            Some("system") if str_of(&v, "subtype").as_deref() == Some("init") => {
                str_of(&v, "session_id").map(Parsed::Session).into_iter().collect()
            }
            Some("stream_event") => self.stream_event(&v["event"]),
            Some("assistant") => self.assistant(&v["message"]),
            Some("result") => {
                let mut out: Vec<Parsed> = str_of(&v, "session_id").map(Parsed::Session).into_iter().collect();
                if v.get("is_error").and_then(Value::as_bool) == Some(true) {
                    let message = str_of(&v, "result")
                        .filter(|r| !r.trim().is_empty())
                        .unwrap_or_else(|| format!("Claude Code stopped: {}", str_of(&v, "subtype").unwrap_or_else(|| "error".into())));
                    out.push(Parsed::Event(AgentEvent::Error { message }));
                }
                out
            }
            _ => Vec::new(),
        }
    }

    fn stream_event(&mut self, event: &Value) -> Vec<Parsed> {
        match event.get("type").and_then(Value::as_str) {
            Some("message_start") => {
                self.streamed = false;
                self.message_id = event["message"]["id"].as_str().map(String::from);
                self.text.new_message();
                Vec::new()
            }
            Some("content_block_delta") if event["delta"]["type"] == "text_delta" => {
                self.streamed = true;
                let delta = event["delta"]["text"].as_str().unwrap_or_default();
                self.text.add(delta).into_iter().collect()
            }
            _ => Vec::new(),
        }
    }

    /// A whole message: its text unless it streamed, and its tool uses.
    fn assistant(&mut self, message: &Value) -> Vec<Parsed> {
        let blocks = message.get("content").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
        let id = message.get("id").and_then(Value::as_str).map(String::from);
        // A message that did not start with deltas shows whole. Deltas
        // whose start had no id belong to this message.
        let same = id == self.message_id || (self.streamed && self.message_id.is_none());
        if !same {
            self.streamed = false;
            self.text.new_message();
        }
        self.message_id = id;
        let mut out = Vec::new();
        for block in blocks {
            match block.get("type").and_then(Value::as_str) {
                Some("text") if !self.streamed => out.extend(self.text.add(block["text"].as_str().unwrap_or_default())),
                Some("tool_use") => {
                    self.text.tool();
                    let name = block["name"].as_str().unwrap_or("Tool").to_string();
                    let detail = tool_detail(&self.root, &block["input"]);
                    out.push(Parsed::Event(AgentEvent::Tool { name, detail }));
                }
                _ => {}
            }
        }
        out
    }
}

/// The input field a tool line shows: the file, command or pattern.
const DETAIL_KEYS: [&str; 9] = ["file_path", "notebook_path", "command", "pattern", "url", "query", "description", "path", "prompt"];

fn tool_detail(root: &Path, input: &Value) -> String {
    DETAIL_KEYS
        .iter()
        .find_map(|key| input.get(*key).and_then(Value::as_str))
        .map(|value| shown_path(root, value.lines().next().unwrap_or_default().trim()))
        .unwrap_or_default()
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

    fn parse(lines: &[&str]) -> Vec<Parsed> {
        let mut parser = ClaudeParser::new(PathBuf::from("/work"));
        lines.iter().flat_map(|l| parser.line(l)).collect()
    }

    const INIT: &str = r#"{"type":"system","subtype":"init","cwd":"/work","session_id":"3f2a-11","tools":["Read","Edit","Bash"],"model":"claude-x","permissionMode":"acceptEdits"}"#;

    #[test]
    fn init_gives_the_session_id() {
        assert_eq!(parse(&[INIT]), [Parsed::Session("3f2a-11".into())]);
    }

    #[test]
    fn text_deltas_stream_and_the_full_message_is_not_repeated() {
        let lines = [
            r#"{"type":"stream_event","event":{"type":"message_start","message":{"id":"msg_1","role":"assistant","content":[]}},"session_id":"3f2a-11"}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}},"session_id":"3f2a-11"}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}},"session_id":"3f2a-11"}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo"}},"session_id":"3f2a-11"}"#,
            r#"{"type":"assistant","message":{"id":"msg_1","role":"assistant","content":[{"type":"text","text":"Hello"}]},"session_id":"3f2a-11"}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_stop","index":0},"session_id":"3f2a-11"}"#,
            r#"{"type":"stream_event","event":{"type":"message_stop"},"session_id":"3f2a-11"}"#,
        ];
        assert_eq!(parse(&lines), [text("Hel"), text("lo")]);
    }

    #[test]
    fn a_whole_message_after_a_streamed_one_is_shown() {
        let lines = [
            r#"{"type":"stream_event","event":{"type":"message_start","message":{"id":"msg_1","content":[]}}}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"One."}}}"#,
            r#"{"type":"assistant","message":{"id":"msg_1","content":[{"type":"text","text":"One."}]}}"#,
            r#"{"type":"assistant","message":{"id":"msg_2","content":[{"type":"text","text":"Two."}]}}"#,
        ];
        assert_eq!(parse(&lines), [text("One."), text("\n\nTwo.")]);
    }

    #[test]
    fn assistant_text_without_deltas_is_shown() {
        let line = r#"{"type":"assistant","message":{"id":"msg_1","role":"assistant","content":[{"type":"text","text":"All done."}]},"session_id":"s"}"#;
        assert_eq!(parse(&[line]), [text("All done.")]);
    }

    #[test]
    fn a_second_message_starts_a_new_paragraph() {
        let start = r#"{"type":"stream_event","event":{"type":"message_start","message":{"content":[]}}}"#;
        let delta = |t: &str| {
            format!(
                r#"{{"type":"stream_event","event":{{"type":"content_block_delta","index":0,"delta":{{"type":"text_delta","text":"{t}"}}}}}}"#
            )
        };
        let (one, two) = (delta("One."), delta("Two."));
        assert_eq!(parse(&[start, &one, start, &two]), [text("One."), text("\n\nTwo.")]);
        let whole =
            |id: &str, t: &str| format!(r#"{{"type":"assistant","message":{{"id":"{id}","content":[{{"type":"text","text":"{t}"}}]}}}}"#);
        assert_eq!(parse(&[&whole("m1", "One."), &whole("m2", "Two.")]), [text("One."), text("\n\nTwo.")]);
    }

    #[test]
    fn tool_uses_name_the_file_or_command() {
        let lines = [
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_1","name":"Edit","input":{"file_path":"/work/src/main.rs","old_string":"a","new_string":"b"}}]},"session_id":"s"}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"ok"}]},"session_id":"s"}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_2","name":"Bash","input":{"command":"cargo test\necho done","description":"Run tests"}}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_3","name":"Read","input":{"file_path":"/elsewhere/x.txt"}}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_4","name":"Grep","input":{"pattern":"fn main","path":"/work"}}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_5","name":"TodoWrite","input":{"todos":[]}}]}}"#,
        ];
        assert_eq!(
            parse(&lines),
            [
                tool("Edit", "src/main.rs"),
                tool("Bash", "cargo test"),
                tool("Read", "/elsewhere/x.txt"),
                tool("Grep", "fn main"),
                tool("TodoWrite", "")
            ]
        );
    }

    #[test]
    fn result_success_is_quiet_and_error_is_reported() {
        let ok = r#"{"type":"result","subtype":"success","is_error":false,"duration_ms":2100,"num_turns":2,"result":"Hello","session_id":"3f2a-12","total_cost_usd":0.012}"#;
        assert_eq!(parse(&[ok]), [Parsed::Session("3f2a-12".into())]);
        let failed = r#"{"type":"result","subtype":"error_during_execution","is_error":true,"result":"API Error: 529 Overloaded","session_id":"s2"}"#;
        assert_eq!(
            parse(&[failed]),
            [Parsed::Session("s2".into()), Parsed::Event(AgentEvent::Error { message: "API Error: 529 Overloaded".into() })]
        );
        let max = r#"{"type":"result","subtype":"error_max_turns","is_error":true,"session_id":"s3"}"#;
        assert_eq!(parse(&[max])[1], Parsed::Event(AgentEvent::Error { message: "Claude Code stopped: error_max_turns".into() }));
    }

    #[test]
    fn other_lines_are_ignored() {
        assert_eq!(parse(&["not json", "{}", r#"{"type":"rate_limit_event"}"#]), []);
    }
}
