//! Model IDs and supported choices from the same Codex home as the agent.
use std::fs::OpenOptions;
use std::io::Read;
use std::path::Path;

use serde_json::Value;
use vstui_protocol::{AgentEffort, AgentModels, CodexModel};

use super::options::{effort_name, valid_id};

const MAX_CACHE_BYTES: u64 = 8 * 1024 * 1024;

pub(crate) fn models() -> AgentModels {
    let codex = super::codex_home(None)
        .as_deref()
        .and_then(catalog)
        .unwrap_or_default();
    AgentModels { codex }
}

fn catalog(home: &Path) -> Option<Vec<CodexModel>> {
    if !home.is_absolute() {
        return None;
    }
    let path = home.join("models_cache.json");
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_CACHE_BYTES {
        return None;
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path).ok()?;
    let mut bytes = Vec::new();
    file.take(MAX_CACHE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_CACHE_BYTES {
        return None;
    }
    let cache: Value = serde_json::from_slice(&bytes).ok()?;
    let mut seen = std::collections::HashSet::new();
    let rows = cache["models"].as_array()?.iter().filter_map(|entry| {
        let id = entry["slug"].as_str()?;
        if entry["visibility"] != "list" || !valid_id(id) || !seen.insert(id) {
            return None;
        }
        use AgentEffort::*;
        let efforts: Vec<_> = [Low, Medium, High, Xhigh, Max, Ultra, Persistent]
            .into_iter()
            .filter(|&level| {
                let name = effort_name(level);
                entry["supported_reasoning_levels"]
                    .as_array()
                    .is_some_and(|levels| {
                        levels
                            .iter()
                            .any(|item| item == name || item["effort"] == name)
                    })
            })
            .collect();
        let default_effort = efforts
            .iter()
            .copied()
            .find(|&level| entry["default_reasoning_level"] == effort_name(level));
        let fast = ["service_tiers", "additional_speed_tiers"]
            .iter()
            .any(|key| {
                entry[key].as_array().is_some_and(|tiers| {
                    tiers.iter().any(|tier| {
                        matches!(
                            tier.as_str().or_else(|| tier["id"].as_str()),
                            Some("fast" | "priority")
                        )
                    })
                })
            });
        let context_window = entry["context_window"]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .filter(|&n| n > 0);
        Some(CodexModel {
            id: id.into(),
            efforts,
            default_effort,
            fast,
            context_window,
        })
    });
    Some(rows.take(256).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn catalog_exposes_only_public_picker_metadata() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        fs::write(
            dir.path().join("models_cache.json"),
            r#"{"models":[
          {"slug":"hidden","visibility":"hide"},
          {"slug":"--bad","visibility":"list"},
          {"slug":"host-alpha","visibility":"list","base_instructions":"private",
           "supported_reasoning_levels":["high",{"effort":"low"},"new"],
           "default_reasoning_level":"high","context_window":128000,
           "additional_speed_tiers":[{"id":"priority"}]},
          {"slug":"host-alpha","visibility":"list"},
          {"slug":"host-beta","visibility":"list","default_reasoning_level":"high","context_window":-1}
        ]}"#,
        )?;
        let rows = catalog(dir.path()).ok_or("missing model list")?;
        assert_eq!(
            serde_json::to_value(rows)?,
            serde_json::json!([
                {"id":"host-alpha","efforts":["low","high"],"defaultEffort":"high","fast":true,"contextWindow":128000},
                {"id":"host-beta","efforts":[],"fast":false}
            ])
        );
        Ok(())
    }

    #[test]
    fn missing_invalid_or_oversized_catalog_is_unavailable() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("models_cache.json");
        assert!(catalog(dir.path()).is_none());
        fs::write(&file, "{")?;
        assert!(catalog(dir.path()).is_none());
        fs::File::create(&file)?.set_len(MAX_CACHE_BYTES + 1)?;
        assert!(catalog(dir.path()).is_none());
        #[cfg(unix)]
        {
            fs::remove_file(&file)?;
            fs::write(dir.path().join("other"), r#"{"models":[]}"#)?;
            std::os::unix::fs::symlink("other", &file)?;
            assert!(catalog(dir.path()).is_none());
        }
        Ok(())
    }
}
