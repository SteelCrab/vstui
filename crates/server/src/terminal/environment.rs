use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};

/// Variables of the editor's own terminal. Programs in vstui's terminal
/// would talk to the wrong terminal with them, or use a wrong size.
const OUTER: &[&str] = &[
    "LINES",
    "COLUMNS",
    "TERM",
    "TERMINFO",
    "COLORTERM",
    "COLORFGBG",
    "TERM_PROGRAM",
    "TERM_PROGRAM_VERSION",
    "TERM_SESSION_ID",
    "TMUX",
    "TMUX_PANE",
    "STY",
    "WINDOWID",
    "VTE_VERSION",
    "WT_SESSION",
    "WT_PROFILE_ID",
    "LC_TERMINAL",
    "LC_TERMINAL_VERSION",
];

/// Prefixes of more such variables.
const OUTER_PREFIXES: &[&str] = &["KITTY_", "WEZTERM_", "ITERM_", "ALACRITTY_", "GHOSTTY_", "KONSOLE_", "HERDR_"];

/// The environment of a terminal's program: `base` (the server's) without
/// the editor terminal's variables, then vstui's terminal variables, then
/// `settings` (`terminal.integrated.env`; `None` removes), then `extra`
/// (the request's).
pub fn environment(
    base: impl Iterator<Item = (OsString, OsString)>,
    settings: &[(String, Option<String>)],
    extra: Option<&BTreeMap<String, Option<String>>>,
) -> Vec<(OsString, OsString)> {
    let outer = |name: &OsStr| {
        let name = name.to_string_lossy();
        OUTER.contains(&name.as_ref()) || OUTER_PREFIXES.iter().any(|p| name.starts_with(p))
    };
    let mut env: BTreeMap<OsString, OsString> = base.map(|(k, v)| (key(k), v)).filter(|(k, _)| !outer(k)).collect();
    let fixed = [
        ("TERM", "xterm-256color"),
        ("COLORTERM", "truecolor"),
        ("TERM_PROGRAM", "vstui"),
        ("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION")),
    ];
    for (k, v) in fixed {
        env.insert(k.into(), v.into());
    }
    let settings = settings.iter().map(|(k, v)| (k, v));
    for (k, v) in settings.chain(extra.into_iter().flatten()) {
        match v {
            Some(v) => env.insert(key(k.into()), v.into()),
            None => env.remove(&key(k.into())),
        };
    }
    env.into_iter().collect()
}

// Windows environment names are case insensitive. A PATH override must
// replace Path, and an explicit null must remove both spellings.
fn key(name: OsString) -> OsString {
    if cfg!(windows) { name.to_ascii_uppercase() } else { name }
}
