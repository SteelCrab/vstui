#!/bin/sh
# Test release selection and updates without using credentials or the network.
set -eu

cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/tools" "$tmp/release"
export HOME="$tmp/test home" PATH="$tmp/tools:$PATH" fixtures="$tmp/release"
installed="$HOME/.local/bin/vstui"
export system cpu libc
unset VSTUI_BIN_DIR

cat > "$tmp/tools/uname" <<'EOF'
#!/bin/sh
case "$1" in
    -s) echo "$system" ;;
    -m) echo "$cpu" ;;
    *) exit 1 ;;
esac
EOF
cat > "$tmp/tools/ldd" <<'EOF'
#!/bin/sh
echo "$libc" >&2
[ "$libc" != musl ]
EOF
cat > "$tmp/tools/gh" <<'EOF'
#!/bin/sh
set -eu
[ "${private:-}" = yes ] || exit 1
case "$1" in
    auth) exit 0 ;;
    release)
        [ "$2 $3 $4 $5 $7 $8" = 'download --repo github.com/SteelCrab/vstui --pattern --pattern SHA256SUMS' ]
        cp "$fixtures/$6" "$fixtures/SHA256SUMS" .
        ;;
    *) exit 1 ;;
esac
EOF
cat > "$tmp/tools/curl" <<'EOF'
#!/bin/sh
set -eu
[ "${private:-}" != yes ]
while [ "$#" -gt 0 ]; do
    case "$1" in
        https://*) url=$1 ;;
        -o) shift; file=$1 ;;
    esac
    shift
done
[ "$url" = "https://github.com/SteelCrab/vstui/releases/latest/download/$file" ]
cp "$fixtures/$file" "$file"
EOF
chmod +x "$tmp/tools/"*

check_install() {
    system=$1 cpu=$2 libc=$3
    asset="vstui-$4"
    printf '%s' "$asset" > "$fixtures/$asset"
    (
        cd "$fixtures"
        if command -v sha256sum >/dev/null 2>&1; then
            sha256sum "$asset"
        else
            shasum -a 256 "$asset"
        fi
    ) > "$fixtures/SHA256SUMS"
    sh < install.sh
    test -x "$installed"
    cmp "$fixtures/$asset" "$installed"
}

export private=yes
check_install Darwin arm64 '' aarch64-macos
unset private
check_install Linux x86_64 GLIBC x86_64-linux-glibc
check_install Linux aarch64 GNU aarch64-linux-glibc
check_install Linux x86_64 musl x86_64-linux-musl
check_install Linux aarch64 musl aarch64-linux-musl

cp "$installed" "$tmp/original"
expect_failure() {
    if sh install.sh > "$tmp/output" 2>&1; then
        echo 'Installer unexpectedly succeeded' >&2
        exit 1
    fi
    if [ -n "${1:-}" ]; then grep -Fq "$1" "$tmp/output"; fi
    cmp "$installed" "$tmp/original"
    test -z "$(find "$HOME/.local/bin" -name '.vstui.*' -print)"
}

printf 'corrupt' > "$fixtures/$asset"
expect_failure
cp "$tmp/original" "$fixtures/$asset"
cat "$fixtures/SHA256SUMS" "$fixtures/SHA256SUMS" > "$tmp/duplicate"
cp "$tmp/duplicate" "$fixtures/SHA256SUMS"
expect_failure 'Expected one SHA256SUMS entry'
: > "$fixtures/SHA256SUMS"
expect_failure 'Expected one SHA256SUMS entry'
rm "$fixtures/$asset"
expect_failure 'Could not download'
system=Darwin cpu=x86_64
expect_failure 'Apple Silicon'
system=Linux cpu=riscv64
expect_failure 'Unsupported CPU'
echo 'Installer tests passed.'
