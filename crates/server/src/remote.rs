//! Remote-SSH on the local machine: the hosts of the SSH config file and the
//! remote folders opened before. The UI starts ssh itself.

use std::path::{Path, PathBuf};

use vstui_protocol::RemoteFolder;

/// The recent remote folders file, in the user settings folder.
const RECENT_FILE: &str = "recent-remotes.json";
/// How many recent remote folders are kept.
pub const RECENT_LIMIT: usize = 10;
/// How deep `Include`s may nest, as in OpenSSH.
const INCLUDE_DEPTH: usize = 16;

/// The SSH config file that `remote.SSH.configFile` names: empty means
/// `~/.ssh/config`, and a leading `~/` or a relative path is under the home
/// folder, as the UI gives it to `ssh -F`. `None` when it needs a home
/// folder and there is none.
pub fn config_path(setting: &str, home: Option<&Path>) -> Option<PathBuf> {
    match setting {
        "" => home.map(|h| h.join(".ssh").join("config")),
        _ if !setting.starts_with(['~', '/']) => home.map(|h| h.join(setting)),
        _ => tilde(setting, home),
    }
}

/// `path` with a leading `~` or `~/` as the home folder.
fn tilde(path: &str, home: Option<&Path>) -> Option<PathBuf> {
    match path.strip_prefix('~') {
        Some("") => home.map(Path::to_path_buf),
        Some(rest) if rest.starts_with('/') => home.map(|h| h.join(rest.trim_start_matches('/'))),
        _ => Some(PathBuf::from(path)),
    }
}

/// The `Host` names of an SSH config file without wildcards (`*`, `?`) or
/// negation (`!`), in file order without repeats. `Include`s are followed:
/// relative paths are under `~/.ssh`, and globs are allowed. A missing file
/// has no hosts.
pub fn hosts(config: &Path, home: &Path) -> Vec<String> {
    let mut found = Vec::new();
    read_config(config, home, 0, &mut found);
    found
}

/// Adds the hosts of one config file to `found`, following its `Include`s.
fn read_config(path: &Path, home: &Path, depth: usize, found: &mut Vec<String>) {
    let Ok(text) = std::fs::read_to_string(path) else { return };
    for line in text.lines() {
        let Some((keyword, args)) = directive(line) else { continue };
        match keyword.to_ascii_lowercase().as_str() {
            "host" => {
                for name in args {
                    let pattern = name.contains(['*', '?']) || name.starts_with('!');
                    if !pattern && !found.contains(&name) {
                        found.push(name);
                    }
                }
            }
            "include" if depth < INCLUDE_DEPTH => {
                for arg in args {
                    let Some(file) = tilde(&arg, Some(home)) else { continue };
                    let file = if file.is_absolute() { file } else { home.join(".ssh").join(file) };
                    for file in expand_glob(&file) {
                        read_config(&file, home, depth + 1, found);
                    }
                }
            }
            _ => {}
        }
    }
}

/// The keyword and arguments of a config line, as OpenSSH splits them: the
/// keyword ends at a blank or `=`, arguments may be in double quotes, and an
/// argument that starts with `#` starts a comment. `None` for blank lines
/// and comments.
fn directive(line: &str) -> Option<(String, Vec<String>)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let end = line.find(|c: char| c.is_whitespace() || c == '=').unwrap_or(line.len());
    let (keyword, rest) = line.split_at(end);
    let rest = rest.trim_start();
    let rest = rest.strip_prefix('=').unwrap_or(rest);
    let mut args = Vec::new();
    let mut chars = rest.chars().peekable();
    loop {
        while chars.next_if(|c| c.is_whitespace()).is_some() {}
        let Some(first) = chars.next() else { break };
        if first == '#' {
            break;
        }
        let arg: String = match first {
            '"' => chars.by_ref().take_while(|&c| c != '"').collect(),
            _ => std::iter::once(first).chain(std::iter::from_fn(|| chars.next_if(|c| !c.is_whitespace()))).collect(),
        };
        args.push(arg);
    }
    Some((keyword.to_string(), args))
}

/// The files a path with glob parts (`*`, `?`, `[`) names, sorted in each
/// folder as glob(3) does. A `*` does not match a leading dot. A path
/// without globs is itself.
fn expand_glob(path: &Path) -> Vec<PathBuf> {
    let mut found = vec![PathBuf::new()];
    for part in path.components() {
        let name = part.as_os_str().to_string_lossy();
        if !name.contains(['*', '?', '[']) {
            found.iter_mut().for_each(|p| p.push(part));
            continue;
        }
        let Ok(glob) = globset::Glob::new(&name) else { return Vec::new() };
        let matcher = glob.compile_matcher();
        found = found
            .iter()
            .flat_map(|dir| {
                let mut names: Vec<String> = std::fs::read_dir(dir)
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .filter(|n| (name.starts_with('.') || !n.starts_with('.')) && matcher.is_match(n))
                    .collect();
                names.sort();
                names.into_iter().map(|n| dir.join(n)).collect::<Vec<_>>()
            })
            .collect();
    }
    found
}

/// The recent remote folders, newest first. A missing or broken file has none.
pub fn recent(config_dir: Option<&Path>) -> Vec<RemoteFolder> {
    let Some(dir) = config_dir else { return Vec::new() };
    let Ok(text) = std::fs::read_to_string(dir.join(RECENT_FILE)) else { return Vec::new() };
    serde_json::from_str(&text).unwrap_or_default()
}

/// Puts `folder` first in the recent folders, keeping at most
/// [`RECENT_LIMIT`], and returns them.
pub fn add_recent(config_dir: Option<&Path>, folder: RemoteFolder) -> Result<Vec<RemoteFolder>, String> {
    let dir = config_dir.ok_or("There is no user settings folder.")?;
    let mut list = recent(Some(dir));
    list.retain(|f| *f != folder);
    list.insert(0, folder);
    list.truncate(RECENT_LIMIT);
    let text = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())? + "\n";
    crate::write_file_atomic(&dir.join(RECENT_FILE), &text)?;
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn folder(host: &str, path: &str) -> RemoteFolder {
        RemoteFolder { host: host.into(), path: path.into() }
    }

    #[test]
    fn config_path_defaults_to_ssh_config_in_home() {
        let home = Path::new("/home/me");
        assert_eq!(config_path("", Some(home)), Some(PathBuf::from("/home/me/.ssh/config")));
        assert_eq!(config_path("~/cfg/ssh", Some(home)), Some(PathBuf::from("/home/me/cfg/ssh")));
        assert_eq!(config_path("/etc/ssh/ssh_config", None), Some(PathBuf::from("/etc/ssh/ssh_config")));
        assert_eq!(config_path("", None), None);
    }

    #[test]
    fn relative_config_path_is_under_the_home_folder() {
        let home = Path::new("/home/me");
        assert_eq!(config_path("cfg/ssh", Some(home)), Some(PathBuf::from("/home/me/cfg/ssh")));
        assert_eq!(config_path("cfg/ssh", None), None);
    }

    #[test]
    fn trailing_comments_are_not_hosts() {
        let home = tempfile::tempdir().unwrap();
        let config = home.path().join(".ssh/config");
        write(&config, "Host web # production box\nHost db#1 other\nInclude extra # more\n");
        write(&home.path().join(".ssh/extra"), "Host extra\n");
        assert_eq!(hosts(&config, home.path()), ["web", "db#1", "other", "extra"]);
    }

    #[test]
    fn hosts_skip_wildcards_and_negations() {
        let home = tempfile::tempdir().unwrap();
        let config = home.path().join(".ssh/config");
        write(
            &config,
            "# mine\nHost alpha beta\n  HostName 10.0.0.1\n\nhost=gamma\nHost *\n  User me\nHost web-? !bad delta \"quoted name\"\n\
             Match host foo\n  User x\nHost alpha\nHOST\tepsilon\n",
        );
        assert_eq!(hosts(&config, home.path()), ["alpha", "beta", "gamma", "delta", "quoted name", "epsilon"]);
    }

    #[test]
    fn missing_config_has_no_hosts() {
        let home = tempfile::tempdir().unwrap();
        assert!(hosts(&home.path().join(".ssh/config"), home.path()).is_empty());
    }

    #[test]
    fn include_follows_relative_absolute_and_glob_paths() {
        let home = tempfile::tempdir().unwrap();
        let ssh = home.path().join(".ssh");
        let other = tempfile::tempdir().unwrap();
        write(&ssh.join("config.d/b.conf"), "Host from-b\n");
        write(&ssh.join("config.d/a.conf"), "Host from-a\nInclude nested\n");
        write(&ssh.join("config.d/.hidden"), "Host hidden\n");
        write(&ssh.join("nested"), "Host from-nested\n");
        write(&ssh.join("work"), "Host from-work\n");
        write(&other.path().join("abs"), "Host from-abs\n");
        let config = ssh.join("config");
        let abs = other.path().join("abs").display().to_string();
        write(&config, &format!("Host first\nInclude config.d/*.conf ~/.ssh/work\nInclude {abs} missing\nHost last\n"));
        assert_eq!(hosts(&config, home.path()), ["first", "from-a", "from-nested", "from-b", "from-work", "from-abs", "last"]);
    }

    #[test]
    fn include_loops_stop() {
        let home = tempfile::tempdir().unwrap();
        let config = home.path().join(".ssh/config");
        write(&config, "Host one\nInclude config\n");
        assert_eq!(hosts(&config, home.path()), ["one"]);
    }

    #[test]
    fn recent_folders_are_newest_first_without_repeats() {
        let dir = tempfile::tempdir().unwrap();
        assert!(recent(Some(dir.path())).is_empty());
        add_recent(Some(dir.path()), folder("a", "/x")).unwrap();
        add_recent(Some(dir.path()), folder("b", "/y")).unwrap();
        let list = add_recent(Some(dir.path()), folder("a", "/x")).unwrap();
        assert_eq!(list, [folder("a", "/x"), folder("b", "/y")]);
        assert_eq!(recent(Some(dir.path())), list);
        assert!(std::fs::read_to_string(dir.path().join(RECENT_FILE)).unwrap().contains("\"host\": \"a\""));
    }

    #[test]
    fn recent_folders_keep_ten() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..12 {
            add_recent(Some(dir.path()), folder("h", &format!("/{i}"))).unwrap();
        }
        let list = recent(Some(dir.path()));
        assert_eq!(list.len(), RECENT_LIMIT);
        assert_eq!(list[0], folder("h", "/11"));
        assert_eq!(list[9], folder("h", "/2"));
    }

    #[test]
    fn broken_recent_file_is_empty_and_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        write(&dir.path().join(RECENT_FILE), "not json");
        assert!(recent(Some(dir.path())).is_empty());
        assert_eq!(add_recent(Some(dir.path()), folder("a", "/x")).unwrap(), [folder("a", "/x")]);
    }

    #[test]
    fn a_reader_never_sees_a_partly_written_recent_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_path_buf();
        add_recent(Some(&path), folder("a", "/1")).unwrap();
        add_recent(Some(&path), folder("a", "/2")).unwrap();
        let writers: Vec<_> = (0..4)
            .map(|t| {
                let path = path.clone();
                std::thread::spawn(move || {
                    for i in 0..200 {
                        add_recent(Some(&path), folder(&format!("w{t}"), &format!("/{i}"))).unwrap();
                    }
                })
            })
            .collect();
        let file = path.join(RECENT_FILE);
        let mut reads = 0;
        while writers.iter().any(|w| !w.is_finished()) {
            let text = std::fs::read_to_string(&file).unwrap();
            let list: Result<Vec<RemoteFolder>, _> = serde_json::from_str(&text);
            assert!(list.is_ok_and(|l| l.len() > 1), "read {reads}: {text:?}");
            reads += 1;
        }
        for writer in writers {
            writer.join().unwrap();
        }
        let names: Vec<_> = std::fs::read_dir(&path).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, [RECENT_FILE], "no temporary file is left");
    }

    #[test]
    fn no_config_folder_means_no_recent_folders() {
        assert!(recent(None).is_empty());
        assert!(add_recent(None, folder("a", "/x")).is_err());
    }
}
