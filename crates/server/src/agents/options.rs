//! Typed, per-turn choices. Config files cannot opt a turn into full access.
use vstui_protocol::{AgentApproval, AgentEffort, AgentOptions, AgentSpeed};

pub(super) fn valid_id(id: &str) -> bool {
    id.len() <= 128
        && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && id.bytes().all(|ch| ch.is_ascii_alphanumeric() || b".-_:".contains(&ch))
}

/// `opus` of `opus[1m]`: the Claude CLI lists a model with a context window
/// of 1M tokens on its own.
fn claude_base(model: &str) -> &str {
    model.strip_suffix("[1m]").unwrap_or(model)
}

/// Whether Claude's fast mode can be asked for.
pub(super) fn claude_fast(model: &str) -> bool {
    matches!(claude_base(model), "opus" | "fable" | "claude-opus-5" | "claude-opus-5-5" | "claude-fable-5-2")
}

/// Whether `claude --effort` takes `effort`.
pub(super) fn claude_effort(model: Option<&str>, effort: AgentEffort) -> bool {
    let legacy = matches!(model.map(claude_base), Some("claude-opus-4-6" | "claude-sonnet-4-6"));
    match effort {
        AgentEffort::Ultra | AgentEffort::Persistent => false,
        AgentEffort::Xhigh | AgentEffort::Ultracode => !legacy,
        AgentEffort::Low | AgentEffort::Medium | AgentEffort::High | AgentEffort::Max => true,
    }
}

pub(super) fn valid_model(provider: &str, model: &str) -> bool {
    if model.len() > 128 {
        return false;
    }
    match provider {
        "claude" => valid_id(claude_base(model)),
        // agy accepts display names as well as model slugs.
        "antigravity" => model.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
            && !model.ends_with(' ')
            && model.bytes().all(|ch| ch.is_ascii_alphanumeric() || b".-_: ()".contains(&ch)),
        "opencode" => {
            let Some((provider, name)) = model.split_once('/') else { return false };
            let (name, variant) = name.split_once('#').map_or((name, None), |(name, variant)| (name, Some(variant)));
            valid_id(provider) && name.split('/').all(valid_id) && variant.is_none_or(valid_id)
        }
        _ => valid_id(model),
    }
}

pub(super) fn validate(provider: &str, options: &AgentOptions) -> Result<(), String> {
    // OpenCode can edit files and execute commands even without --auto.
    // A worker runs as a read-only agent instead.
    if provider == "opencode" && options.confirmed != Some(true) && options.worker != Some(true) {
        return Err("Confirm this OpenCode turn before sending.".into());
    }
    if options == &AgentOptions::default() {
        return Ok(());
    }
    if provider == "custom" {
        return Err("The custom provider does not support model options.".into());
    }
    if options.model.as_deref().is_some_and(|model| !valid_model(provider, model)) {
        return Err("Invalid model ID.".into());
    }
    if matches!(provider, "antigravity" | "opencode") {
        if options.approval.is_some() || (provider == "antigravity" && options.confirmed.is_some())
            || options.effort.is_some() || options.speed.is_some()
        {
            return Err("Antigravity and OpenCode support model selection only.".into());
        }
        return Ok(());
    }
    let confirm = matches!(options.approval, Some(AgentApproval::Ask | AgentApproval::Full));
    if confirm != options.confirmed.unwrap_or(false) {
        return Err("Confirm the selected approval mode for this turn.".into());
    }
    if provider == "codex"
        && (options.speed == Some(AgentSpeed::Standard) || options.effort == Some(AgentEffort::Ultracode))
    {
        return Err("Unsupported Codex model option.".into());
    }
    if provider == "claude" {
        let model = options.model.as_deref();
        if options.effort.is_some_and(|effort| !claude_effort(model, effort)) {
            return Err("Unsupported Claude effort.".into());
        }
        if options.speed.is_some() && !model.is_some_and(claude_fast) {
            return Err("Select Opus or Fable to change speed.".into());
        }
    }
    Ok(())
}

pub(super) fn effort_name(effort: AgentEffort) -> &'static str {
    match effort {
        AgentEffort::Low => "low",
        AgentEffort::Medium => "medium",
        AgentEffort::High => "high",
        AgentEffort::Xhigh => "xhigh",
        AgentEffort::Max => "max",
        AgentEffort::Ultra => "ultra",
        AgentEffort::Persistent => "persistent",
        AgentEffort::Ultracode => "ultracode",
    }
}

pub(super) fn codex_args(options: &AgentOptions, session: Option<&str>, configured: &str) -> Vec<String> {
    let mut args = vec!["exec".into()];
    if options.approval == Some(AgentApproval::Auto) {
        // An exec option, not a resume option. It selects its own workspace-write sandbox.
        args.push("--approve-for-me".into());
    }
    if session.is_some() {
        args.push("resume".into());
    }
    args.extend(["--json".into(), "--skip-git-repo-check".into()]);
    if let Some(model) = &options.model {
        args.extend(["--model".into(), model.clone()]);
    }
    if let Some(effort) = options.effort {
        args.extend(["-c".into(), format!("model_reasoning_effort=\"{}\"", effort_name(effort))]);
    }
    if options.speed == Some(AgentSpeed::Fast) {
        args.extend(["-c".into(), "service_tier=\"fast\"".into()]);
    }
    match options.approval {
        Some(AgentApproval::Full) => args.push("--dangerously-bypass-approvals-and-sandbox".into()),
        Some(AgentApproval::Auto) => {}
        mode => {
            let read_only = matches!(mode, Some(AgentApproval::Ask | AgentApproval::Plan));
            let sandbox = if read_only || configured == "read-only" { "read-only" } else { "workspace-write" };
            // The resume subcommand does not accept --sandbox.
            if session.is_some() {
                args.extend(["-c".into(), format!("sandbox_mode=\"{sandbox}\"")]);
            } else {
                args.extend(["--sandbox".into(), sandbox.into()]);
            }
            if read_only {
                // This client confirms the turn, not individual tools.
                args.extend(["-c".into(), "approval_policy=\"never\"".into()]);
            }
        }
    }
    if let Some(id) = session {
        args.push(id.to_string());
    }
    args.push("-".into());
    args
}

pub(super) fn claude_args(args: &mut Vec<String>, options: &AgentOptions, configured: &str) {
    if let Some(model) = &options.model {
        args.extend(["--model".into(), model.clone()]);
    }
    if let Some(effort) = options.effort {
        args.extend(["--effort".into(), effort_name(effort).into()]);
    }
    if let Some(speed) = options.speed {
        let fast = speed == AgentSpeed::Fast;
        args.extend(["--settings".into(), format!("{{\"fastMode\":{fast}}}")]);
    }
    let mode = match options.approval {
        Some(AgentApproval::Full) => "bypassPermissions",
        Some(AgentApproval::Auto) => "auto",
        Some(AgentApproval::Ask) => "manual",
        Some(AgentApproval::Plan) => "plan",
        None if configured == "default" => return,
        None if configured == "plan" => "plan",
        None => "acceptEdits",
    };
    // A headless turn cannot answer the workflow prompt. Workflow agents accept
    // edits, so only a turn that already does may start them without asking.
    if options.effort == Some(AgentEffort::Ultracode) && mode == "acceptEdits" {
        args.extend(["--allowedTools".into(), "Workflow".into()]);
    }
    args.extend(["--permission-mode".into(), mode.into()]);
    if matches!(options.approval, Some(AgentApproval::Auto | AgentApproval::Ask)) {
        args.extend(["--permission-prompts".into(), "none".into()]);
    }
}
