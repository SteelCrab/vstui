//! Native child-agent activity reported by the parent CLI. Retain only a
//! short public label and state, never the prompt or the child's answer.
use std::collections::BTreeMap;

use serde_json::Value;
use vstui_protocol::{
    AgentEvent, SubagentStatus,
    SubagentStatus::{Completed, Failed, Running, Stopped},
};

use super::Parsed;

const MAX_AGENTS: usize = 128;

#[derive(Default)]
pub(super) struct Subagents {
    agents: BTreeMap<String, Child>,
    anonymous_ends: BTreeMap<String, SubagentStatus>,
    // Claude task_updated has only task_id. Agent and Task use tool_use_id.
    tasks: BTreeMap<String, String>,
}

struct Child {
    label: String,
    status: SubagentStatus,
    background: bool,
}

impl Child {
    fn event(&self, id: &str) -> Parsed {
        Parsed::Event(AgentEvent::Subagent { id: id.into(), label: self.label.clone(), status: self.status })
    }

    fn finish(&mut self, id: &str, status: SubagentStatus) -> Option<Parsed> {
        if self.status != Running || status == Running {
            return None;
        }
        self.status = status;
        Some(self.event(id))
    }
}

fn id(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| valid_id(id))
}

fn valid_id(id: &str) -> bool {
    (1..=128).contains(&id.len()) && id.bytes().all(|c| c.is_ascii_alphanumeric() || b"_.:-".contains(&c))
}

fn label(value: &Value) -> String {
    ["description", "name", "nickname", "subagent_type"]
        .iter()
        .filter_map(|key| value[*key].as_str()?.lines().next())
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.contains(char::is_control))
        .unwrap_or_default()
        .chars()
        .take(96)
        .collect()
}

fn state(value: &Value) -> Option<SubagentStatus> {
    match value.as_str()? {
        "pending_init" | "running" | "in_progress" => Some(Running),
        "completed" => Some(Completed),
        "errored" | "failed" | "not_found" => Some(Failed),
        "interrupted" | "shutdown" | "stopped" | "cancelled" | "canceled" => Some(Stopped),
        _ => None,
    }
}

impl Subagents {
    fn report(&mut self, id: &str, label: String, status: SubagentStatus) -> Option<Parsed> {
        if let Some(child) = self.agents.get_mut(id) {
            let rename = child.label.is_empty() && !label.is_empty();
            if child.status == status && !rename {
                return None;
            }
            if rename {
                child.label = label;
            }
            child.status = status;
        } else if self.agents.len() < MAX_AGENTS {
            self.agents.insert(id.into(), Child { label, status, background: false });
        } else {
            return None;
        }
        Some(self.agents.get(id)?.event(id))
    }

    pub(super) fn codex(&mut self, item: &Value) -> Vec<Parsed> {
        let states = &item["agents_states"];
        let receivers = item["receiver_thread_ids"].as_array().into_iter().flatten().filter_map(id).filter(|id| states.get(*id).is_none());
        let keys = states.as_object().into_iter().flat_map(|map| map.keys()).map(String::as_str).filter(|s| valid_id(s));
        let mut events = Vec::new();
        for target in receivers.take(MAX_AGENTS).chain(keys.take(MAX_AGENTS)) {
            if item["sender_thread_id"] == target {
                continue;
            }
            let agent = &states[target];
            // The tool's completion is not the child's completion. In
            // particular a successful spawn usually reports pending_init.
            let status = match (item["tool"].as_str(), item["status"].as_str(), state(&agent["status"])) {
                (Some("close_agent" | "interrupt_agent"), Some("completed"), None | Some(Running)) => Stopped,
                (_, _, Some(status)) => status,
                (Some("spawn_agent"), Some("in_progress" | "completed"), None) => Running,
                (Some("spawn_agent"), Some("failed"), None) => Failed,
                (Some("spawn_agent"), Some("interrupted"), None) => Stopped,
                (Some("resume_agent" | "followup_task"), Some("completed"), None) => Running,
                _ => continue,
            };
            if status != Running {
                self.anonymous_ends.clear();
            }
            events.extend(self.report(target, label(agent), status));
        }
        events
    }

    pub(super) fn codex_activity(&mut self, item: &Value) -> Vec<Parsed> {
        let status = match item["kind"].as_str() {
            Some("completed") => Completed,
            Some("interrupted") => Stopped,
            _ => return Vec::new(),
        };
        if let Some(key) = id(&item["agent_thread_id"]) {
            self.anonymous_ends.clear();
            return self.report(key, String::new(), status).into_iter().collect();
        }
        // Codex exec with multi_agent_v2 can omit the thread ID. Attribute
        // only when every running child has the same confirmed outcome.
        let Some(call) = id(&item["id"]) else { return Vec::new() };
        let running = self.agents.values().filter(|child| child.status == Running).count();
        if running == 0 || self.anonymous_ends.len() >= MAX_AGENTS {
            return Vec::new();
        }
        self.anonymous_ends.insert(call.into(), status);
        if self.anonymous_ends.len() != running || self.anonymous_ends.values().any(|s| *s != status) {
            return Vec::new();
        }
        self.anonymous_ends.clear();
        self.agents.iter_mut().filter_map(|(id, child)| child.finish(id, status)).collect()
    }

    pub(super) fn claude_start(&mut self, block: &Value) -> Option<Parsed> {
        let tool = id(&block["id"])?;
        if self.agents.contains_key(tool) {
            return None;
        }
        self.report(tool, label(&block["input"]), Running)
    }

    pub(super) fn claude_task(&mut self, task: &Value) -> Option<Parsed> {
        let key = id(&task["task_id"])?;
        let tool = id(&task["tool_use_id"]);
        if task["subtype"] == "task_started" {
            if !matches!(task["task_type"].as_str(), Some("local_agent" | "remote_agent"))
                && !tool.is_some_and(|id| self.agents.contains_key(id))
            {
                return None;
            }
            let child = tool.unwrap_or(key);
            if self.tasks.len() < MAX_AGENTS {
                self.tasks.insert(key.into(), child.into());
            }
            let event =
                if self.agents.get(child).is_none_or(|c| c.status == Running) { self.report(child, label(task), Running) } else { None };
            self.agents.get_mut(child)?.background |= task["is_backgrounded"] == true;
            return event;
        }
        let status = match task["subtype"].as_str()? {
            "task_updated" => state(&task["patch"]["status"])?,
            "task_notification" => state(&task["status"])?,
            _ => return None,
        };
        let child = self.tasks.get(key).map(String::as_str).or(tool)?;
        self.agents.get_mut(child)?.finish(child, status)
    }

    /// True means the result belongs to a child, including a background
    /// launch acknowledgement or a duplicate final notification.
    pub(super) fn claude_result(&mut self, block: &Value, result: &Value, out: &mut Vec<Parsed>) -> bool {
        let Some(tool) = id(&block["tool_use_id"]) else { return false };
        let Some(child) = self.agents.get_mut(tool) else { return false };
        if child.status == Running {
            let status = if block["is_error"] == true {
                Failed
            } else if let Some(status) = state(&result["status"]) {
                status
            } else if child.background || result["isAsync"] == true || result["status"] == "async_launched" {
                return true;
            } else {
                Completed
            };
            out.extend(child.finish(tool, status));
        }
        true
    }
}
