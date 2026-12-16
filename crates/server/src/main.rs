use std::io;

fn main() -> io::Result<()> {
    let root = std::env::current_dir()?;
    let mut server = vstui_server::Server::new(root);
    vstui_server::run(&mut server, io::stdin().lock(), io::stdout().lock())
}
