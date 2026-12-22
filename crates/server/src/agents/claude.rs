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
    model: Option<String>,
    text: Paragraphs,
    usage: super::usage::ClaudeUsage,
    images: super::images::ToolImages,
    subagents: super::subagents::Subagents,
}

impl ClaudeParser {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root, streamed: false, message_id: None, model: None, text: Paragraphs::default(),
            usage: Default::default(), images: Default::default(), subagents: Default::default(),
        }
    }

    /// What one line says. Lines that are not JSON, or of kinds the view
    /// does not show, give nothing.
    pub fn line(&mut self, line: &str) -> Vec<Parsed> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        // Nested replies, tools and deltas share stdout with the parent.
        // They must not affect its transcript, streaming cursor or token count.
        if !v["parent_tool_use_id"].is_null() {
            return Vec::new();
        }
        let str_of = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(String::from);
        match v.get("type").and_then(Value::as_str) {
            Some("system") if str_of(&v, "subtype").as_deref() == Some("init") => {
                let version = v["claude_code_version"].as_str().filter(|s| {
                    s.len() <= 20 && s.split('.').count() == 3
                        && s.split('.').all(|part| (1..=6).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit()))
                });
                str_of(&v, "session_id").map(Parsed::Session).into_iter().chain(self.info(&v, version)).collect()
            }
            Some("system") => self.subagents.claude_task(&v).into_iter().collect(),
            Some("rate_limit_event") => super::usage::claude_quotas(&v["rate_limit_info"]),
            Some("stream_event") => self.stream_event(&v["event"]),
            Some("user") => {
                // Claude reports tool results as user turns. Do not echo attached images.
                let mut out = Vec::new();
                let mut child_result = false;
                if let Some(blocks) = v["message"]["content"].as_array() {
                    for block in blocks {
                        if block["type"] == "tool_result" {
                            if self.subagents.claude_result(block, &v["tool_use_result"], &mut out) {
                                child_result = true;
                            } else {
                                self.images.collect(&block["content"], &mut out);
                            }
                        }
                    }
                }
                if !child_result && out.is_empty() {
                    self.images.collect(&v["tool_use_result"]["content"], &mut out);
                }
                out
            }
            Some("assistant") => {
                let mut out = self.assistant(&v["message"]);
                out.extend(self.info(&v["message"], None));
                out.extend(self.usage.message(&v["message"]));
                out
            }
            Some("result") => {
                let mut out: Vec<Parsed> = str_of(&v, "session_id").map(Parsed::Session).into_iter().collect();
                out.extend(self.usage.result(&v));
                if v.get("is_error").and_then(Value::as_bool) == Some(true) {
                    let message = str_of(&v, "result")
                        .filter(|r| !r.trim().is_empty())
                        .or_else(|| v["errors"].as_array()?.iter().find_map(Value::as_str).map(str::to_owned))
                        .unwrap_or_else(|| format!("Claude Code stopped: {}", str_of(&v, "subtype").unwrap_or_else(|| "error".into())));
                    out.push(Parsed::Event(AgentEvent::Error { message }));
                }
                out
            }
            _ => Vec::new(),
        }
    }

    // An alias or the initial model can change after a fallback. Streaming
    // and whole messages normally report the same model many times.
    fn info(&mut self, message: &Value, version: Option<&str>) -> Option<Parsed> {
        let model = message["model"].as_str().filter(|id| {
            let base = match id.strip_suffix("[1m]") {
                Some(base) => base,
                None => id,
            };
            super::options::valid_id(base) && self.model.as_deref() != Some(*id)
        });
        let model = match model {
            Some(id) => {
                self.model = Some(id.into());
                self.model.clone()
            }
            None if version.is_none() => return None,
            None => None,
        };
        Some(Parsed::Event(AgentEvent::ClaudeInfo { model, version: version.map(String::from) }))
    }

    fn stream_event(&mut self, event: &Value) -> Vec<Parsed> {
        match event.get("type").and_then(Value::as_str) {
            Some("message_start") => {
                self.usage.start(&event["message"]);
                self.streamed = false;
                self.message_id = event["message"]["id"].as_str().map(String::from);
                self.text.new_message();
                self.info(&event["message"], None).into_iter().collect()
            }
            Some("message_delta") => self.usage.delta(&event["usage"]).into_iter().collect(),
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
                Some("tool_use") if matches!(block["name"].as_str(), Some("Agent" | "Task")) => {
                    out.extend(self.subagents.claude_start(block));
                }
                Some("tool_use") => {
                    self.text.tool();
                    let name = block["name"].as_str().unwrap_or("Tool").to_string();
                    let detail = if name == "AskUserQuestion" {
                        question_detail(&block["input"]).unwrap_or_default()
                    } else {
                        tool_detail(&self.root, &block["input"])
                    };
                    out.push(Parsed::Event(AgentEvent::Tool { name, detail }));
                }
                _ => {}
            }
        }
        out
    }
}

/// The CLI runs headless. A single choice can be answered in a follow-up
/// turn. Keep only its visible labels, never arbitrary tool arguments.
fn question_detail(input: &Value) -> Option<String> {
    let [item] = input["questions"].as_array()?.as_slice() else {
        return None;
    };
    if !item["multiSelect"].is_null() && item["multiSelect"] != false {
        return None;
    }
    let question = item["question"].as_str()?;
    let choices = item["options"].as_array()?;
    if question.len() > 2048 || !(2..=8).contains(&choices.len()) {
        return None;
    }
    let options: Vec<&str> = choices
        .iter()
        .map(|option| option["label"].as_str().filter(|label| label.len() <= 1024))
        .collect::<Option<_>>()?;
    Some(serde_json::json!({ "question": question, "options": options }).to_string())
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

    #[test]
    fn latest_main_message_has_its_own_window_and_includes_cached_input_once() {
        let events = parse(&[
            r#"{"type":"assistant","message":{"model":"a","usage":{"input_tokens":50,"output_tokens":8}}}"#,
            r#"{"type":"assistant","message":{"model":"b","usage":{"input_tokens":7,"cache_creation_input_tokens":30,"cache_read_input_tokens":40,"output_tokens":3}}}"#,
            r#"{"type":"assistant","parent_tool_use_id":"tool","message":{"model":"a","usage":{"input_tokens":100,"output_tokens":18}}}"#,
            r#"{"type":"result","modelUsage":{"a":{"contextWindow":500},"b":{"contextWindow":1000}},"usage":{"input_tokens":5000,"output_tokens":200}}"#,
        ]);
        let usage: Vec<_> = events.into_iter().filter(|event| matches!(event, Parsed::Event(AgentEvent::Usage { .. }))).collect();
        assert_eq!(usage.len(), 3);
        assert_eq!(usage.last(), Some(&Parsed::Event(AgentEvent::Usage { used: 80, limit: Some(1000), turn_only: false })));
    }

    #[test]
    fn aggregate_counts_are_never_reported_as_context_occupancy() {
        let events = parse(&[r#"{"type":"result","usage":{"input_tokens":90,"output_tokens":15}}"#]);
        assert_eq!(events, [Parsed::Event(AgentEvent::Usage { used: 105, limit: None, turn_only: true })]);
    }

    fn parse(lines: &[&str]) -> Vec<Parsed> {
        let mut parser = ClaudeParser::new(PathBuf::from("/work"));
        lines.iter().flat_map(|l| parser.line(l)).collect()
    }

    #[test]
    fn report_the_main_model_and_cli_version_without_repeating_streamed_metadata() {
        let events = parse(&[
            r#"{"type":"system","subtype":"init","session_id":"3f2a-11","model":"claude-opus-5-6","claude_code_version":"2.1.354","cwd":"/private"}"#,
            r#"{"type":"stream_event","event":{"type":"message_start","message":{"model":"claude-opus-5-6"}}}"#,
            r#"{"type":"assistant","parent_tool_use_id":"tool","message":{"model":"claude-haiku-5-5"}}"#,
            r#"{"type":"assistant","message":{"model":"claude-opus-5-6"}}"#,
            r#"{"type":"stream_event","event":{"type":"message_start","message":{"model":"claude-opus-5-5"}}}"#,
            r#"{"type":"assistant","message":{"model":"claude-sonnet-5-6[1m]"}}"#,
        ]);
        assert_eq!(events, [
            Parsed::Session("3f2a-11".into()),
            Parsed::Event(AgentEvent::ClaudeInfo { model: Some("claude-opus-5-6".into()), version: Some("2.1.354".into()) }),
            Parsed::Event(AgentEvent::ClaudeInfo { model: Some("claude-opus-5-5".into()), version: None }),
            Parsed::Event(AgentEvent::ClaudeInfo { model: Some("claude-sonnet-5-6[1m]".into()), version: None }),
        ]);
    }

    #[test]
    fn missing_or_invalid_metadata_does_not_affect_the_session() {
        assert_eq!(parse(&[
            r#"{"type":"system","subtype":"init","session_id":"s","model":"bad\nname","claude_code_version":"2.1.3\u001b"}"#,
            r#"{"type":"assistant","message":{"model":"<synthetic>"}}"#,
            r#"{"type":"system","subtype":"init","claude_code_version":"2.1.352"}"#,
            r#"{"type":"system","subtype":"init","session_id":"old"}"#,
        ]), [
            Parsed::Session("s".into()),
            Parsed::Event(AgentEvent::ClaudeInfo { model: None, version: Some("2.1.352".into()) }),
            Parsed::Session("old".into()),
        ]);
    }

    #[test]
    fn synchronous_tasks_finish_only_once_and_shell_tasks_are_not_subagents() {
        use vstui_protocol::SubagentStatus::*;
        let events = parse(&[
            r#"{"type":"system","subtype":"task_started","task_id":"sh","task_type":"local_bash","description":"private command"}"#,
            r#"{"type":"system","subtype":"task_updated","task_id":"sh","patch":{"status":"completed"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"one","name":"Task","input":{"description":"Review\nprivate","prompt":"private"}},{"type":"tool_use","id":"two","name":"Agent","input":{"subagent_type":"test"}}]}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"one","content":"private reply"},{"type":"tool_result","tool_use_id":"two","is_error":true,"content":"private error"}]}}"#,
            r#"{"type":"system","subtype":"task_notification","task_id":"not-an-agent","tool_use_id":"two","status":"completed"}"#,
        ]);
        let child = |id: &str, label: &str, status| Parsed::Event(AgentEvent::Subagent { id: id.into(), label: label.into(), status });
        assert_eq!(events, [child("one", "Review", Running), child("two", "test", Running), child("one", "Review", Completed), child("two", "test", Failed)]);
    }

    #[test]
    fn asynchronous_launch_is_not_completion_and_stopped_tasks_preserve_their_label() {
        use vstui_protocol::SubagentStatus::*;
        let child = |status| Parsed::Event(AgentEvent::Subagent { id: "tool".into(), label: "Inspect".into(), status });
        let mut parser = ClaudeParser::new(PathBuf::new());
        assert_eq!(parser.line(r#"{"type":"system","subtype":"task_started","task_type":"local_agent","task_id":"task","tool_use_id":"tool","description":"Inspect"}"#), [child(Running)]);
        assert!(parser.line(r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tool"}]},"tool_use_result":{"isAsync":true,"status":"async_launched"}}"#).is_empty());
        assert_eq!(parser.line(r#"{"type":"system","subtype":"task_notification","task_id":"task","status":"stopped"}"#), [child(Stopped)]);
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
    fn questions_keep_only_one_prompt_and_its_single_choice_labels() -> Result<(), serde_json::Error> {
        let line = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"AskUserQuestion","input":{"questions":[{"question":"Which?","options":[{"label":"A","description":"private"},{"label":"B"}]}],"command":"private"}}]}}"#;
        let parsed = parse(&[line]);
        let [Parsed::Event(AgentEvent::Tool { name, detail })] = parsed.as_slice() else {
            panic!("expected one question tool event, got {parsed:?}");
        };
        assert_eq!(name, "AskUserQuestion");
        assert_eq!(
            serde_json::from_str::<Value>(detail)?,
            serde_json::json!({"question":"Which?","options":["A","B"]})
        );
        let mut input =
            serde_json::from_str::<Value>(line)?["message"]["content"][0]["input"].take();
        input["questions"][0]["multiSelect"] = true.into();
        assert_eq!(question_detail(&input), None);
        input["questions"][0]["multiSelect"] = false.into();
        input["questions"][0]["options"][1]["label"] = Value::Null;
        assert_eq!(question_detail(&input), None);
        Ok(())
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
