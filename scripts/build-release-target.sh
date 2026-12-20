#!/usr/bin/env bash
# Package one target on an x86_64 Ubuntu or Apple Silicon Actions runner.
set -euo pipefail
target=${1:?Rust target required}
arch=${target%%-*}
key=${target//-/_}
tools=$(mktemp -d)
trap 'rm -rf "$tools"' EXIT

install_toolchain() {
    curl -fsSL --retry 3 "$1" -o "$tools/toolchain.tar.xz"
    echo "$2  $tools/toolchain.tar.xz" | sha256sum -c -
    tar -xJf "$tools/toolchain.tar.xz" --strip-components=1 -C "$tools"
}

case "$target" in
    *-unknown-linux-*)
        install_toolchain https://ziglang.org/download/0.17.1/zig-x86_64-linux-0.17.1.tar.xz \
            3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a
        export PATH="$tools:$PATH"
        # cc-rs and rustc supply Rust triples and linker flags that Zig cannot parse.
        cat > "$tools/zig-cc" <<'WRAPPER'
#!/usr/bin/env bash
args=()
for arg in "$@"; do
    case "$arg" in
        --target=*|--driver-mode=*|-Wl,--fix-cortex-a53-843419) ;;
        *) args+=("$arg") ;;
    esac
done
exec zig cc -target "$ZIG_TARGET" "${args[@]}"
WRAPPER
        printf '#!/bin/sh\nexec zig ar "$@"\n' > "$tools/zig-ar"
        chmod +x "$tools/zig-cc" "$tools/zig-ar"
        export "CC_$key=$tools/zig-cc" "AR_$key=$tools/zig-ar"
        if [[ "$target" == *-musl ]]; then
            export ZIG_TARGET="$arch-linux-musl" "CARGO_TARGET_${key^^}_LINKER=rust-lld"
        else
            export ZIG_TARGET="$arch-linux-gnu.2.28" "CARGO_TARGET_${key^^}_LINKER=$tools/zig-cc"
        fi
        ;;
    *-pc-windows-gnullvm)
        install_toolchain https://github.com/mstorsjo/llvm-mingw/releases/download/20261215/llvm-mingw-20261215-ucrt-ubuntu-22.04-x86_64.tar.xz \
            7f4e94c4c3a22644d55d161c15c3c0cb4aae2373a83af87e460bb8c0af7058be
        export PATH="$tools/bin:$PATH"
        compiler="$tools/bin/$arch-w64-mingw32-clang"
        export "CC_$key=$compiler" "AR_$key=$tools/bin/llvm-ar" "CARGO_TARGET_${key^^}_LINKER=$compiler"
        ;;
    aarch64-apple-darwin) ;;
    *) echo "Unsupported target: $target" >&2; exit 1 ;;
esac
python3 scripts/package-release.py --target "$target"
