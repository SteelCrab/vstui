use std::io;
use std::path::PathBuf;
use std::sync::mpsc::{self, Sender};

use vstui_server::{Event, Server, config_dir_from, read_requests, serve};

fn main() -> io::Result<()> {
    // Remote-SSH compares this with the copy on a remote host.
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("vstui-server {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    #[cfg(unix)]
    {
        use vstui_server::attach;
        let args: Vec<std::ffi::OsString> = std::env::args_os().collect();
        let flag = args.get(1).and_then(|a| a.to_str());
        match flag {
            Some(vstui_server::NEW_SESSION_FLAG) => vstui_server::exec_in_new_session(&args[2..]),
            Some(vstui_server::TERMINAL_FLAG) => vstui_server::exec_in_terminal(&args[2..]),
            Some(attach::CAPABILITIES_FLAG) => {
                println!("{}", attach::CAPABILITIES);
                return Ok(());
            }
            Some(attach::ATTACH_FLAG) => attach::attach(&args[2..]),
            Some(attach::DAEMON_FLAG) => {
                let root = std::env::current_dir()?;
                return attach::daemon(&args[2..], |tx| server(root, tx));
            }
            _ => {}
        }
    }
    #[cfg(windows)]
    if std::env::args().nth(1).as_deref() == Some("--capabilities") {
        // No sessions that outlive the connection: Remote-SSH hosts run Unix.
        return Ok(());
    }
    let root = std::env::current_dir()?;
    let (tx, rx) = mpsc::channel();
    let mut server = server(root, tx.clone());
    // Not joined: a blocked stdin read must not keep the process alive after shutdown.
    std::thread::spawn(move || read_requests(io::stdin().lock(), tx));
    serve(&mut server, rx, io::stdout().lock())
}

/// The server of the folder `root`, with this machine's settings.
fn server(root: PathBuf, tx: Sender<Event>) -> Server {
    let var = std::env::var_os;
    // Tests of the binary set this, so they never start a real language server.
    let defaults = var("VSTUI_NO_DEFAULT_LANGUAGE_SERVERS").is_none();
    let mut server = Server::with_watch(root, tx).with_default_language_servers(defaults);
    #[cfg(unix)]
    if let Ok(exe) = std::env::current_exe() {
        server = server.with_agent_launcher(exe);
    }
    let home = var("HOME").filter(|h| !h.is_empty());
    #[cfg(windows)]
    let home = home.or_else(|| var("USERPROFILE").filter(|h| !h.is_empty()));
    if let Some(home) = home.clone() {
        server = server.with_home(home.into());
    }
    if let Some(dir) = config_dir_from(var("VSTUI_CONFIG_DIR"), var("XDG_CONFIG_HOME"), home) {
        // Created so it can be watched for a settings file to appear.
        match std::fs::create_dir_all(&dir) {
            Ok(()) => server = server.with_config_dir(dir),
            Err(e) => eprintln!("no user settings: cannot create {}: {e}", dir.display()),
        }
    }
    server
}
