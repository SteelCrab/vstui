//! Keep context occupancy separate from the sum billed across a turn's tool calls.
use serde_json::Value;
use vstui_protocol::AgentEvent;

use super::Parsed;

fn count(value: &Value) -> Option<u32> {
    value.as_u64()?.try_into().ok()
}

fn input_tokens(usage: &Value, claude: bool) -> Option<u32> {
    let mut input = count(&usage["input_tokens"])?;
    // Claude reports cached tokens separately, Codex includes them in its input.
    if claude {
        for key in ["cache_read_input_tokens", "cache_creation_input_tokens"] {
            if let Some(value) = usage.get(key).filter(|v| !v.is_null()) {
                input = input.checked_add(count(value)?)?;
            }
        }
    }
    Some(input)
}

fn tokens(usage: &Value, claude: bool) -> Option<u32> {
    input_tokens(usage, claude)?.checked_add(count(&usage["output_tokens"])?)
}

fn event(used: u32, limit: Option<u32>, turn_only: bool) -> Parsed {
    Parsed::Event(AgentEvent::Usage { used, limit: limit.filter(|n| *n > 0), turn_only })
}

#[derive(Default)]
pub(super) struct ClaudeUsage {
    latest: Option<(String, u32)>,
    streaming: Option<(String, u32)>,
}

impl ClaudeUsage {
    pub fn start(&mut self, message: &Value) {
        let model = message["model"].as_str().unwrap_or_default();
        self.streaming = input_tokens(&message["usage"], true).map(|input| (model.to_owned(), input));
    }

    pub fn delta(&mut self, usage: &Value) -> Option<Parsed> {
        let (model, input) = self.streaming.as_ref()?;
        // The delta count is cumulative for this message, not an increment.
        let used = input.checked_add(count(&usage["output_tokens"])?)?;
        self.record(model.to_owned(), used)
    }

    pub fn message(&mut self, message: &Value) -> Option<Parsed> {
        let model = message["model"].as_str().unwrap_or_default();
        let used = tokens(&message["usage"], true)?;
        self.record(model.to_owned(), used)
    }

    fn record(&mut self, model: String, used: u32) -> Option<Parsed> {
        let latest = (model, used);
        if self.latest.as_ref() == Some(&latest) {
            return None;
        }
        self.latest = Some(latest);
        Some(event(used, None, false))
    }

    pub fn result(&self, result: &Value) -> Option<Parsed> {
        let models = result["modelUsage"].as_object();
        let window = |model: &str| {
            let models = models?;
            let usage = models.get(model).or_else(|| {
                if model.is_empty() && models.len() == 1 {
                    return models.values().next();
                }
                // Long-context variants can carry a suffix in one of the two CLI records.
                fn base(name: &str) -> &str {
                    name.strip_suffix("[1m]").unwrap_or(name)
                }
                let mut matching = models.iter().filter(|(name, _)| base(name) == base(model));
                let (_, value) = matching.next()?;
                matching.next().is_none().then_some(value)
            })?;
            count(&usage["contextWindow"]).filter(|limit| *limit > 0)
        };
        let Some((model, used)) = &self.latest else {
            return Some(event(tokens(&result["usage"], true)?, window(""), true));
        };
        Some(event(*used, Some(window(model)?), false))
    }
}

/// Claude emits one window in older versions and a map of current windows
/// in newer ones. An allowed status without utilization is not a zero.
pub(super) fn claude_quotas(info: &Value) -> Vec<Parsed> {
    let windows = &info["unifiedWindows"];
    let mut events = Vec::new();
    for (key, label) in [
        ("seven_day", "weekly"),
        ("five_hour", "5h"),
        ("seven_day_sonnet", "Sonnet · 7d"),
        ("seven_day_opus", "Opus · 7d"),
        ("seven_day_fable", "Fable · 7d"),
    ] {
        let data = if windows[key].is_object() {
            &windows[key]
        } else if info["rateLimitType"] == key {
            info
        } else {
            continue;
        };
        let Some(used) = data["utilization"].as_f64().filter(|n| (0.0..=1.0).contains(n)) else { continue };
        let resets_at = count(&data["resetsAt"]);
        if !data["resetsAt"].is_null() && resets_at.is_none() {
            continue;
        }
        events.push(Parsed::Event(AgentEvent::Quota {
            window: label.into(),
            basis_points: (used * 10_000.0).round() as u32,
            resets_at,
        }));
    }
    events
}

pub(super) fn codex_context(info: &Value) -> Option<Parsed> {
    let last = info.get("last_token_usage")?;
    let used = count(&last["total_tokens"]).or_else(|| tokens(last, false))?;
    Some(event(used, count(&info["model_context_window"]), false))
}

pub(super) fn codex(usage: &Value) -> Option<Parsed> {
    codex_context(usage).or_else(|| Some(event(tokens(usage, false)?, None, true)))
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

    #[test]
    fn claude_rate_limit_events_are_separate_from_context() {
        let mut parser = super::super::claude::ClaudeParser::new(Default::default());
        let rows = parser.line(r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","unifiedWindows":{"five_hour":{"utilization":0.075,"resetsAt":1900001000},"seven_day":{"utilization":0.61,"resetsAt":1900601000}}}}"#);
        assert_eq!(rows, [
            Parsed::Event(AgentEvent::Quota { window: "weekly".into(), basis_points: 6100, resets_at: Some(1900601000) }),
            Parsed::Event(AgentEvent::Quota { window: "5h".into(), basis_points: 750, resets_at: Some(1900001000) }),
        ]);
        assert_eq!(claude_quotas(&json!({"rateLimitType":"five_hour","utilization":0})), [
            Parsed::Event(AgentEvent::Quota { window: "5h".into(), basis_points: 0, resets_at: None }),
        ]);
        assert_eq!(claude_quotas(&json!({"unifiedWindows":{"seven_day_fable":{"utilization":0.5}}})), [
            Parsed::Event(AgentEvent::Quota { window: "Fable · 7d".into(), basis_points: 5000, resets_at: None }),
        ]);
        for value in [
            json!({"status":"allowed","rateLimitType":"five_hour"}),
            json!({"rateLimitType":"five_hour","utilization":-1}),
            json!({"rateLimitType":"seven_day","utilization":1.5}),
            json!({"rateLimitType":"five_hour","utilization":0.5,"resetsAt":-1}),
            json!({"rateLimitType":"overage","utilization":0.5}),
        ] {
            assert!(claude_quotas(&value).is_empty());
        }
    }

    #[test]
    fn claude_stream_tokens_include_cache_once_and_never_use_session_totals_as_context() {
        let mut parser = super::super::claude::ClaudeParser::new(Default::default());
        parser.line(r#"{"type":"stream_event","event":{"type":"message_start","message":{"model":"claude-sonnet","usage":{"input_tokens":9,"cache_read_input_tokens":400,"cache_creation_input_tokens":60,"output_tokens":1}}}}"#);
        assert_eq!(parser.line(r#"{"type":"stream_event","event":{"type":"message_delta","usage":{"output_tokens":31}}}"#), [event(500, None, false)]);
        assert_eq!(parser.line(r#"{"type":"result","modelUsage":{"claude-sonnet[1m]":{"contextWindow":1000000}},"usage":{"input_tokens":90000,"output_tokens":100}}"#), [event(500, Some(1_000_000), false)]);
        let mut parser = super::super::claude::ClaudeParser::new(Default::default());
        assert_eq!(parser.line(r#"{"type":"result","modelUsage":{"claude-opus":{"contextWindow":200000}},"usage":{"input_tokens":90000,"output_tokens":100}}"#), [event(90100, Some(200000), true)]);
    }
}
