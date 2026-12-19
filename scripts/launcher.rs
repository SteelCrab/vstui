//! Keep the user's current directory while resolving the bundled runtime next
//! to this executable. The extension host also uses this runtime via execPath.
use std::env;
use std::io;
use std::process::Command;

fn main() -> io::Result<()> {
    let exe = env::current_exe()?;
    let root = exe
        .parent()
        .ok_or_else(|| io::Error::other("Cannot locate the vstui installation"))?;
    let bin = root.join("bin");
    let mut ui = Command::new(bin.join(if cfg!(windows) { "bun.exe" } else { "bun" }));
    let mut config = std::ffi::OsString::from("--config=");
    config.push(root.join("app/bunfig.toml"));
    ui.arg("--no-install")
        .arg("--no-env-file")
        .arg(config)
        .arg(root.join("app/src/main.ts"))
        .args(env::args_os().skip(1));
    #[cfg(target_os = "linux")]
    ui.env(
        "OPENTUI_LIBC",
        if cfg!(target_env = "musl") {
            "musl"
        } else {
            "glibc"
        },
    );
    #[cfg(windows)]
    {
        if env::var_os("HOME").is_none() {
            if let Some(home) = env::var_os("USERPROFILE") {
                ui.env("HOME", home);
            }
        }
        std::process::exit(ui.status()?.code().unwrap_or(1))
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(ui.exec())
    }
}
