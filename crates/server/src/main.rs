use std::io;
use std::sync::mpsc;

use vstui_server::{Server, config_dir_from, read_requests, serve};

fn main() -> io::Result<()> {
    #[cfg(unix)]
    {
        let args: Vec<std::ffi::OsString> = std::env::args_os().collect();
        if args.get(1).is_some_and(|a| a == vstui_server::NEW_SESSION_FLAG) {
            vstui_server::exec_in_new_session(&args[2..]);
        }
        if args.get(1).is_some_and(|a| a == vstui_server::TERMINAL_FLAG) {
            vstui_server::exec_in_terminal(&args[2..]);
        }
    }
    let root = std::env::current_dir()?;
    let (tx, rx) = mpsc::channel();
    let mut server = Server::with_watch(root, tx.clone());
    #[cfg(unix)]
    if let Ok(exe) = std::env::current_exe() {
        server = server.with_agent_launcher(exe);
    }
    let var = std::env::var_os;
    if let Some(dir) = config_dir_from(var("VSTUI_CONFIG_DIR"), var("XDG_CONFIG_HOME"), var("HOME")) {
        // Created so it can be watched for a settings file to appear.
        match std::fs::create_dir_all(&dir) {
            Ok(()) => server = server.with_config_dir(dir),
            Err(e) => eprintln!("no user settings: cannot create {}: {e}", dir.display()),
        }
    }
    // Not joined: a blocked stdin read must not keep the process alive after shutdown.
    std::thread::spawn(move || read_requests(io::stdin().lock(), tx));
    serve(&mut server, rx, io::stdout().lock())
}
