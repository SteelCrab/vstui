"""Build a standalone executable per Rust target. Requires Bun, Cargo and each target's toolchain."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import gzip

ROOT = Path(__file__).resolve().parents[1]
UI = ROOT / "packages/ui"
BUN = "1.4.5"
INTEGRITY = json.loads((ROOT / f"scripts/bun-{BUN}.json").read_text())
TARGETS = {
    "x86_64-unknown-linux-gnu": "linux-x86_64-glibc",
    "aarch64-unknown-linux-gnu": "linux-aarch64-glibc",
    "x86_64-unknown-linux-musl": "linux-x86_64-musl",
    "aarch64-unknown-linux-musl": "linux-aarch64-musl",
    "x86_64-pc-windows-gnullvm": "windows-x86_64",
    "aarch64-pc-windows-gnullvm": "windows-aarch64",
    "aarch64-apple-darwin": "macos-aarch64",
}


def run(*args, cwd=ROOT):
    subprocess.run(args, cwd=cwd, check=True)


def download(cache, name, url, expected):
    path = cache / name
    if not path.exists():
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            local = Path(tmp) / name
            run("curl", "-fsSL", "--retry", "3", url, "-o", local)
            local.replace(path)
    digest = base64.b64encode(hashlib.sha512(path.read_bytes()).digest()).decode()
    if "sha512-" + digest != expected:
        raise ValueError(f"Checksum mismatch for {path}")
    return path


def runtime(cache, root, package, suffix):
    name = f"{package}-{BUN}.tgz"
    archive = download(cache, name, f"https://registry.npmjs.org/@oven/{package}/-/{name}", INTEGRITY[package])
    dest = root / "bin" / ("bun" + suffix)
    with tarfile.open(archive) as tf, dest.open("wb") as f:
        shutil.copyfileobj(tf.extractfile("package/bin/" + dest.name), f)
    dest.chmod(0o755)
    license_file = download(cache, f"bun-{BUN}-LICENSE.md",
                            f"https://raw.githubusercontent.com/oven-sh/bun/bun-v{BUN}/LICENSE.md",
                            INTEGRITY["license"])
    shutil.copy2(license_file, root / "bin/BUN-LICENSE.md")


def ui_files(temp, root, platform, arch, libc):
    build = temp / "deps"
    for rel in ("bun.lock", "package.json", "packages/ui/package.json", "packages/protocol/package.json"):
        (build / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / rel, build / rel)
    run("bun", "install", "--production", "--frozen-lockfile", "--ignore-scripts",
        "--linker=hoisted", "--backend=copyfile", f"--os={platform}", f"--cpu={arch}",
        *([f"--libc={libc}"] if libc else []), cwd=build)
    app = root / "app"
    app.mkdir()
    (app / "bunfig.toml").write_text("# Bundled runtime configuration.\n")
    shutil.copy2(UI / "package.json", app)
    for part in ("assets", "themes", "native", "src", "l10n"):
        shutil.copytree(UI / part, app / part, ignore=shutil.ignore_patterns(".DS_Store", "*.log"))
    modules = build / "node_modules"
    # Exclude workspace links, developer binaries and the other Linux libc.
    native = f"core-{platform}-{arch}" + ("-musl" if libc == "musl" else "")
    if not (modules / "@opentui" / native).is_dir():
        raise ValueError(f"Missing {native}")
    bindings = list((modules / "@napi-rs").glob("canvas-*/*.node"))
    if len(bindings) != 1:
        raise ValueError(f"Unexpected canvas targets: {bindings}")
    for path in (modules / "@opentui").glob("core-*"):
        if path.name != native:
            shutil.rmtree(path)
    (app / "node_modules").mkdir()
    for package in modules.iterdir():
        if not package.name.startswith(".") and package.name != "@vstui":
            shutil.move(package, app / "node_modules" / package.name)
    if any(p.is_symlink() for p in app.rglob("*")):
        raise ValueError("The runtime must not contain symlinks")


def executable(target, root, out):
    system, cpu, *abi = TARGETS[target].split("-")
    suffix = ".exe" if system == "windows" else ""
    dest = out / ("-".join(["vstui", cpu, system, *abi]) + suffix)
    shutil.copyfile(ROOT / "scripts/smoke-release.ts", root / "smoke-release.ts")
    payload = root.parent / "runtime.tar.gz"

    def normalize(info):
        if not (info.isfile() or info.isdir()):
            raise ValueError(f"Unexpected runtime entry: {info.name}")
        info.uid = info.gid = info.mtime = 0
        info.uname = info.gname = ""
        info.mode = 0o755 if info.isdir() or info.name.startswith("bin/") else 0o644
        return info

    with gzip.GzipFile(payload, "wb", compresslevel=6, mtime=0) as stream:
        with tarfile.open(fileobj=stream, mode="w|") as tf:
            for item in ("app", "bin", "smoke-release.ts"):
                tf.add(root / item, arcname=item, filter=normalize)

    target_dir = ROOT / os.getenv("CARGO_TARGET_DIR", "target")
    subprocess.run(["cargo", "build", "--release", "--locked", "--manifest-path",
                    "scripts/launcher/Cargo.toml", "--target", target, "--target-dir", target_dir],
                   cwd=ROOT, check=True, env=dict(os.environ, VSTUI_PAYLOAD=str(payload.resolve()),
                   VSTUI_PAYLOAD_SHA256=hashlib.sha256(payload.read_bytes()).hexdigest()))
    binary = target_dir / target / "release" / ("vstui" + suffix)
    staged = root.parent / dest.name
    shutil.copy2(binary, staged)
    staged.replace(dest)
    return dest


def package(target, out, cache):
    system, cpu, *abi = TARGETS[target].split("-")
    libc = abi[0] if abi else ""
    os_name = {"windows": "win32", "macos": "darwin", "linux": "linux"}[system]
    arch = "arm64" if cpu == "aarch64" else "x64"
    suffix = ".exe" if system == "windows" else ""
    bun_name = "bun-" + ("darwin" if system == "macos" else system)
    bun_name += "-" + ("aarch64" if arch == "arm64" else "x64") + ("-musl" if libc == "musl" else "")
    with tempfile.TemporaryDirectory(dir=out) as scratch:
        temp = Path(scratch)
        root = temp / "runtime"
        (root / "bin").mkdir(parents=True)
        server = "vstui-server" + suffix
        target_dir = ROOT / os.getenv("CARGO_TARGET_DIR", "target")
        shutil.copy2(target_dir / target / "release" / server, root / "bin" / server)
        runtime(cache, root, bun_name, suffix)
        ui_files(temp, root, os_name, arch, libc)
        return executable(target, root, out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", choices=TARGETS, action="append", help="May repeat. Defaults to all.")
    parser.add_argument("--out", type=Path, default=ROOT / "target/dist")
    args = parser.parse_args()
    output = args.out.resolve()
    output.mkdir(parents=True, exist_ok=True)
    cache = ROOT / "target/release-cache"
    cache.mkdir(parents=True, exist_ok=True)
    if subprocess.check_output(["bun", "--version"], text=True).strip() != BUN:
        raise RuntimeError(f"Use Bun {BUN} to build this release")
    targets = args.target or list(TARGETS)
    os.environ["CARGO_PROFILE_RELEASE_STRIP"] = "symbols"
    run("cargo", "build", "--locked", "--release", "-p", "vstui-server",
        *("--target=" + target for target in targets))
    sums = []
    for target in targets:
        path = package(target, output, cache)
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        sums.append(f"{digest}  {path.name}\n")
        print(path.name, flush=True)
    if set(targets) == set(TARGETS):
        (output / "SHA256SUMS").write_text("".join(sums))
