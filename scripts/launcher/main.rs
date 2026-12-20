//! A single executable with a private, content-addressed runtime. Bun and
//! native modules need real paths, including when spawning the extension host.
use flate2::read::GzDecoder;
use std::env;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

const PAYLOAD: &[u8] = include_bytes!(env!("VSTUI_PAYLOAD"));

fn unpack(cache: &Path) -> io::Result<PathBuf> {
    let root = cache.join(env!("VSTUI_PAYLOAD_SHA256"));
    if root.is_dir() {
        return Ok(root);
    }
    fs::create_dir_all(cache)?;
    let temp = tempfile::Builder::new()
        .prefix(".install-")
        .tempdir_in(cache)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(temp.path(), fs::Permissions::from_mode(0o700))?;
    }
    tar::Archive::new(GzDecoder::new(PAYLOAD)).unpack(temp.path())?;
    // Only complete installations become visible. Another process may win.
    match fs::rename(temp.path(), &root) {
        Ok(()) => Ok(root),
        Err(_) if root.is_dir() => Ok(root),
        Err(e) => Err(e),
    }
}

fn main() -> io::Result<()> {
    #[cfg(windows)]
    let cache = env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    let cache = env::home_dir().map(|home| home.join("Library/Caches"));
    #[cfg(target_os = "linux")]
    let cache = env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| env::home_dir().map(|home| home.join(".cache")));
    let cache = cache
        .filter(|path| path.is_absolute())
        .ok_or_else(|| io::Error::other("Cannot locate the runtime cache"))?;
    let root = unpack(&cache.join("vstui/runtimes"))?;
    let bin = root.join("bin");
    let mut ui = Command::new(bin.join(if cfg!(windows) { "bun.exe" } else { "bun" }));
    let mut config = std::ffi::OsString::from("--config=");
    config.push(root.join("app/bunfig.toml"));
    ui.arg("--no-install").arg("--no-env-file").arg(config);
    if env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--self-test")) {
        ui.current_dir(&root)
            .arg(root.join("smoke-release.ts"))
            .arg(env::current_exe()?);
    } else {
        ui.env("VSTUI_LAUNCHER", env::current_exe()?)
            .arg(root.join("app/src/main.ts"))
            .args(env::args_os().skip(1));
    }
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
