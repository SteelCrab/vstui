//! OpenCode run --format json emits completed text and tool parts.
use serde_json::Value;
use vstui_protocol::AgentEvent;

use super::{Paragraphs, Parsed};

#[derive(Default)]
pub(super) struct OpenCodeParser {
    session: Option<String>,
    text: Paragraphs,
    pub answered: bool,
}

impl OpenCodeParser {
    pub fn line(&mut self, line: &str) -> Vec<Parsed> {
        let Ok(event) = serde_json::from_str::<Value>(line) else { return vec![] };
        let mut out = vec![];
        let kind = event["type"].as_str();
        if let Some(id) = event["sessionID"].as_str().filter(|s| !s.is_empty()) {
            if let Some(current) = &self.session {
                if id != current {
                    return out;
                }
            } else if matches!(kind, Some("step_start" | "text" | "tool_use")) {
                self.session = Some(id.into());
                out.push(Parsed::Session(id.into()));
            }
        }
        let part = &event["part"];
        match kind {
            Some("text") => {
                if let Some(text) = part["text"].as_str().filter(|s| !s.is_empty()) {
                    self.answered = true;
                    self.text.new_message();
                    out.extend(self.text.add(text));
                }
            }
            Some("tool_use") => {
                if let Some(name) = part["tool"].as_str() {
                    self.text.tool();
                    out.push(Parsed::Event(AgentEvent::Tool { name: name.into(), detail: String::new() }));
                }
            }
            Some("error") => {
                let error = &event["error"];
                let message = error["message"].as_str().or_else(|| error["data"]["message"].as_str())
                    .or_else(|| error.as_str()).filter(|s| !s.is_empty()).unwrap_or("OpenCode stopped with an error.");
                out.push(Parsed::Event(AgentEvent::Error { message: message.into() }));
            }
            _ => {}
        }
        out
    }
}
