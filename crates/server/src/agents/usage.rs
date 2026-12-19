//! Keep context occupancy separate from the sum billed across a turn's tool calls.
use serde_json::Value;
use vstui_protocol::AgentEvent;

use super::Parsed;

fn count(value: &Value) -> Option<u32> {
    value.as_u64()?.try_into().ok()
}

fn tokens(usage: &Value, claude: bool) -> Option<u32> {
    let mut input = count(&usage["input_tokens"])?;
    // Claude reports cached tokens separately, Codex includes them in its input.
    if claude {
        for key in ["cache_read_input_tokens", "cache_creation_input_tokens"] {
            if let Some(value) = usage.get(key).filter(|v| !v.is_null()) {
                input = input.checked_add(count(value)?)?;
            }
        }
    }
    input.checked_add(count(&usage["output_tokens"])?)
}

fn event(used: u32, limit: Option<u32>, turn_only: bool) -> Parsed {
    Parsed::Event(AgentEvent::Usage { used, limit: limit.filter(|n| *n > 0), turn_only })
}

#[derive(Default)]
pub(super) struct ClaudeUsage {
    latest: Option<(String, u32)>,
}

impl ClaudeUsage {
    pub fn message(&mut self, message: &Value) -> Option<Parsed> {
        let model = message["model"].as_str().unwrap_or_default();
        let used = tokens(&message["usage"], true)?;
        self.latest = Some((model.to_owned(), used));
        Some(event(used, None, false))
    }

    pub fn result(&self, result: &Value) -> Option<Parsed> {
        let Some((model, used)) = &self.latest else {
            return Some(event(tokens(&result["usage"], true)?, None, true));
        };
        let models = result["modelUsage"].as_object()?;
        let usage = models.get(model).or_else(|| if model.is_empty() && models.len() == 1 { models.values().next() } else { None })?;
        let limit = count(&usage["contextWindow"])?;
        Some(event(*used, Some(limit), false))
    }
}

pub(super) fn codex(usage: &Value) -> Option<Parsed> {
    if let Some(last) = usage.get("last_token_usage") {
        let used = count(&last["total_tokens"]).or_else(|| tokens(last, false))?;
        return Some(event(used, count(&usage["model_context_window"]), false));
    }
    Some(event(tokens(usage, false)?, None, true))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reject_negative_or_overflowing_counts_and_zero_limits() {
        assert_eq!(codex(&json!({"input_tokens":-1,"output_tokens":4})), None);
        assert_eq!(codex(&json!({"input_tokens":u32::MAX,"output_tokens":1})), None);
        assert_eq!(codex(&json!({"last_token_usage":{"total_tokens":5},"model_context_window":0})), Some(event(5, None, false)));
        assert_eq!(codex(&json!({"last_token_usage":{"total_tokens":9},"model_context_window":100})), Some(event(9, Some(100), false)));
    }
}
