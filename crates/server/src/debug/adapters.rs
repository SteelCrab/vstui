//! Debug adapters by debug type: `vstui.debugAdapters` over vstui's
//! defaults. An adapter talks over stdio (`command`) or a socket (`port`,
//! with a `command` to start it first, or without one to connect to a
//! running adapter).

use serde_json::Value;

/// How to reach one adapter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdapterConfig {
    /// The program and its arguments; `${port}` in them is the port.
    /// Empty: connect to `port` only.
    pub command: Vec<String>,
    /// A socket adapter's port; 0: the adapter listens on a port it picks
    /// and prints (`listening at …:port`, as dlv does).
    pub port: Option<u16>,
    /// Programs to try in turn when the first one is not found.
    pub fallbacks: Vec<String>,
}

/// One `vstui.debugAdapters` entry; `Some(None)` for `null`, `None` when
/// it is not an adapter.
pub fn parse(value: &Value) -> Option<Option<AdapterConfig>> {
    if value.is_null() {
        return Some(None);
    }
    let object = value.as_object()?;
    let command: Vec<String> = match object.get("command") {
        None => Vec::new(),
        Some(c) => {
            c.as_array()?.iter().map(|i| i.as_str().map(String::from)).collect::<Option<_>>().filter(|c: &Vec<String>| !c.is_empty())?
        }
    };
    let port = match object.get("port") {
        None => None,
        Some(p) => Some(u16::try_from(p.as_u64()?).ok()?),
    };
    if command.is_empty() && port.is_none() {
        return None;
    }
    Some(Some(AdapterConfig { command, port, fallbacks: Vec::new() }))
}

/// vstui's adapter of a debug type.
fn default_for(debug_type: &str) -> Option<AdapterConfig> {
    let words = |w: &[&str]| w.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let stdio = |command: &[&str], fallbacks: &[&str]| AdapterConfig { command: words(command), port: None, fallbacks: words(fallbacks) };
    match debug_type {
        "lldb" | "lldb-dap" => Some(stdio(&["lldb-dap"], &["lldb-vscode"])),
        "debugpy" | "python" => Some(stdio(&["python3", "-m", "debugpy.adapter"], &[])),
        "go" => Some(AdapterConfig { port: Some(0), ..stdio(&["dlv", "dap", "--listen", "127.0.0.1:${port}"], &[]) }),
        _ => None,
    }
}

/// The adapter of a debug type: the user's entry, else vstui's default.
pub fn adapter_for(debug_type: &str, user: &serde_json::Map<String, Value>) -> Result<AdapterConfig, String> {
    let found = match user.get(debug_type).map(parse) {
        Some(Some(entry)) => entry,
        // A wrong entry is reported when the settings are read.
        Some(None) | None => default_for(debug_type),
    };
    found.ok_or_else(|| match debug_type {
        "node" | "pwa-node" | "node-terminal" | "chrome" | "pwa-chrome" => format!(
            "Debugging type \"{debug_type}\" needs VS Code's js-debug adapter. Install it and set vstui.debugAdapters.{debug_type} \
             in the user settings, such as {{\"command\": [\"node\", \"/path/to/js-debug/src/dapDebugServer.js\", \"${{port}}\", \"127.0.0.1\"], \"port\": 8123}}."
        ),
        _ => format!("There is no debug adapter for type \"{debug_type}\". Add one to vstui.debugAdapters in the user settings."),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn map(value: Value) -> serde_json::Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn entries_are_a_command_a_port_or_both() {
        let stdio = AdapterConfig { command: vec!["a".into(), "-x".into()], port: None, fallbacks: Vec::new() };
        assert_eq!(parse(&json!({"command": ["a", "-x"]})), Some(Some(stdio)));
        let socket = AdapterConfig { command: Vec::new(), port: Some(4711), fallbacks: Vec::new() };
        assert_eq!(parse(&json!({"port": 4711})), Some(Some(socket)));
        assert_eq!(parse(&json!({"command": ["dlv"], "port": 0})).unwrap().unwrap().port, Some(0));
        assert_eq!(parse(&Value::Null), Some(None));
        for bad in [json!({}), json!({"command": []}), json!({"command": "a"}), json!({"port": 70000}), json!(3)] {
            assert_eq!(parse(&bad), None, "{bad}");
        }
    }

    #[test]
    fn defaults_for_lldb_python_and_go() {
        let none = serde_json::Map::new();
        let lldb = adapter_for("lldb", &none).unwrap();
        assert_eq!((lldb.command, lldb.fallbacks), (vec!["lldb-dap".to_string()], vec!["lldb-vscode".to_string()]));
        assert_eq!(adapter_for("lldb-dap", &none).unwrap().command, ["lldb-dap"]);
        assert_eq!(adapter_for("debugpy", &none).unwrap().command, ["python3", "-m", "debugpy.adapter"]);
        assert_eq!(adapter_for("python", &none).unwrap().command, ["python3", "-m", "debugpy.adapter"]);
        let go = adapter_for("go", &none).unwrap();
        assert_eq!((go.command, go.port), (vec!["dlv".into(), "dap".into(), "--listen".into(), "127.0.0.1:${port}".into()], Some(0)));
    }

    #[test]
    fn the_user_entry_wins_and_null_removes_a_default() {
        let user = map(json!({"lldb": {"command": ["/opt/lldb-dap"]}, "go": null, "fake": {"port": 9}}));
        assert_eq!(adapter_for("lldb", &user).unwrap().command, ["/opt/lldb-dap"]);
        assert_eq!(adapter_for("lldb", &user).unwrap().fallbacks, Vec::<String>::new());
        assert_eq!(adapter_for("fake", &user).unwrap().port, Some(9));
        let err = adapter_for("go", &user).unwrap_err();
        assert_eq!(err, "There is no debug adapter for type \"go\". Add one to vstui.debugAdapters in the user settings.");
    }

    #[test]
    fn node_says_it_needs_js_debug() {
        let err = adapter_for("pwa-node", &serde_json::Map::new()).unwrap_err();
        assert!(err.contains("js-debug") && err.contains("vstui.debugAdapters"), "{err}");
    }
}
