#!/bin/sh
set -eu

repo=SteelCrab/vstui

fail() {
    printf 'vstui: %s\n' "$*" >&2
    exit 1
}

release_asset() {
    os=$(uname -s)
    case $(uname -m) in
        arm64|aarch64) arch=aarch64 ;;
        x86_64|amd64) arch=x86_64 ;;
        *) fail "Unsupported CPU: $(uname -m)" ;;
    esac
    case "$os" in
        Darwin)
            [ "$arch" = aarch64 ] || fail 'macOS requires Apple Silicon.'
            echo vstui-aarch64-macos
            ;;
        Linux)
            case $(LC_ALL=C ldd --version 2>&1 || true) in
                *musl*) libc=musl ;;
                *GLIBC*|*glibc*|*GNU*) libc=glibc ;;
                *)
                    if [ -f "/lib/ld-musl-$arch.so.1" ]; then
                        libc=musl
                    elif getconf GNU_LIBC_VERSION >/dev/null 2>&1; then
                        libc=glibc
                    else
                        fail 'Could not identify glibc or musl. Check ldd --version.'
                    fi
                    ;;
            esac
            echo "vstui-$arch-linux-$libc"
            ;;
        *) fail "Unsupported system: $os. See the Windows instructions in README.md." ;;
    esac
}

github_login() {
    command -v gh >/dev/null 2>&1 && gh auth token --hostname github.com >/dev/null 2>&1
}

download_release() {
    printf 'Downloading %s\n' "$asset"
    if github_login; then
        gh release download --repo "github.com/$repo" --pattern "$asset" --pattern SHA256SUMS
    else
        for file in SHA256SUMS "$asset"; do
            curl -fsSL --proto '=https' --retry 3 "https://github.com/$repo/releases/latest/download/$file" -o "$file" ||
                fail "Could not download $file. For private access, run gh auth login and retry."
        done
    fi
    awk -v name="$asset" '$2 == name { print $1 "  " name; n++ } END { exit n != 1 }' SHA256SUMS > check ||
        fail "Expected one SHA256SUMS entry for $asset."
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum -c check
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 -c check
    else
        fail 'Install sha256sum or shasum to verify the download.'
    fi
}

build_main() {
    for tool in git curl python3 bun cargo rustc; do
        command -v "$tool" >/dev/null 2>&1 || fail "Building main requires $tool."
    done
    if github_login; then
        gh repo clone "github.com/$repo" source -- --depth 1 --branch main
    else
        git clone --depth 1 --branch main "https://github.com/$repo.git" source
    fi
    target=$(rustc -vV | awk '$1 == "host:" { print $2 }')
    python3 source/scripts/package-release.py --target "$target" --out "$PWD"
}

install() {
    mode=${1:-}
    case "$mode" in
        ''|--main) ;;
        *) fail 'Usage: sh install.sh [--main]' ;;
    esac
    [ "$#" -le 1 ] || fail 'Usage: sh install.sh [--main]'
    asset=$(release_asset)
    bin_dir=${VSTUI_BIN_DIR:-"$HOME/.local/bin"}
    case "$bin_dir" in
        /*) ;;
        *) fail 'VSTUI_BIN_DIR must be an absolute path.' ;;
    esac
    dest="$bin_dir/vstui"
    if [ -d "$dest" ] || [ -L "$dest" ]; then
        fail "Refusing to replace a directory or symbolic link at $dest."
    fi
    mkdir -p "$bin_dir"
    tmp=$(mktemp -d "$bin_dir/.vstui.XXXXXXXX")
    trap 'rm -rf "$tmp"' EXIT
    trap 'exit 1' HUP INT TERM

    (
        cd "$tmp"
        if [ "$mode" = --main ]; then
            build_main
        else
            download_release
        fi
        chmod 755 "$asset"
        mv -f "$asset" "$dest"
    )
    printf 'Installed %s\n' "$dest"
    case ":$PATH:" in
        *":$bin_dir:"*) printf 'Run: vstui .\n' ;;
        *) printf 'Run: "%s" .\n' "$dest" ;;
    esac
}

install "$@"
