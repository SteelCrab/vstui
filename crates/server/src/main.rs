use std::io;
use std::sync::mpsc;

use vstui_server::{Server, read_requests, serve};

fn main() -> io::Result<()> {
    let root = std::env::current_dir()?;
    let (tx, rx) = mpsc::channel();
    let mut server = Server::with_watch(root, tx.clone());
    // Not joined: a blocked stdin read must not keep the process alive after shutdown.
    std::thread::spawn(move || read_requests(io::stdin().lock(), tx));
    serve(&mut server, rx, io::stdout().lock())
}
