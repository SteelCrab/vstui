//! Antigravity headless mode exchanges one JSON object per line.
use serde_json::Value;
use vstui_protocol::AgentEvent;

use super::{Paragraphs, Parsed};

pub(super) fn input(prompt: &str) -> String {
    // A newline in the prompt must never start another turn or a control message.
    let message = serde_json::json!({"event": "user", "message": {"content": prompt}});
    format!("{message}\n")
}

#[derive(Default)]
pub(super) struct AntigravityParser {
    conversation: Option<String>,
    step: Option<u64>,
    text: Paragraphs,
    streamed: bool,
    pub complete: bool,
}

impl AntigravityParser {
    pub fn line(&mut self, line: &str) -> Vec<Parsed> {
        let Ok(event) = serde_json::from_str::<Value>(line) else { return vec![] };
        let mut out = vec![];
        match event["event"].as_str() {
            Some("init") => {
                self.conversation = event["conversation_id"].as_str().map(str::to_owned);
            }
            Some("step_update") => {
                let step = &event["step_update"];
                if let (Some(id), Some(current)) = (&self.conversation, step["conversation_id"].as_str())
                    && id != current
                {
                    return out;
                }
                match step["step_type"].as_str() {
                    Some("agent_response") => {
                        let index = step["step_index"].as_u64();
                        if self.step != index {
                            self.text.new_message();
                            self.step = index;
                        }
                        if let Some(delta) = step["text_delta"].as_str().and_then(|delta| self.text.add(delta)) {
                            self.streamed = true;
                            out.push(delta);
                        }
                    }
                    Some("tool") if step["state"] == "DONE" => {
                        if let Some(name) = step["tool_name"].as_str() {
                            self.text.tool();
                            out.push(Parsed::Event(AgentEvent::Tool { name: name.into(), detail: String::new() }));
                        }
                    }
                    _ => {}
                }
            }
            Some("result") => {
                let result = &event["result"];
                if result["status"] != "SUCCESS" {
                    let message = result["error"].as_str().filter(|s| !s.is_empty()).map(str::to_owned)
                        .unwrap_or_else(|| format!("Antigravity stopped: {}", result["status"].as_str().unwrap_or("unknown status")));
                    return vec![Parsed::Event(AgentEvent::Error { message })];
                }
                if let Some(id) = self.conversation.as_deref().or_else(|| result["conversation_id"].as_str()) {
                    out.push(Parsed::Session(id.into()));
                }
                if !self.streamed {
                    out.extend(result["response"].as_str().and_then(|text| self.text.add(text)));
                }
                self.complete = self.streamed || result["response"].as_str().is_some_and(|s| !s.is_empty());
            }
            _ => {}
        }
        out
    }
}
