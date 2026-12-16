// A fake ssh for tests: an `sh` script that skips ssh's options and the host,
// then runs the remote command on this machine, as a login shell on the
// remote host would, with HOME set to a temp "remote home".

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export type FakeSsh = {
  /** The script, for `remote.SSH.path`. */
  path: string
  /** The remote home folder. */
  home: string
  /** The arguments of every ssh run, one line each. */
  calls: () => string[]
}

export type FakeSshOptions = {
  /** What `uname -s` and `uname -m` print on the "remote host". */
  uname?: { os: string; arch: string }
  /** Shell lines run first, such as a failure: `echo denied >&2; exit 255`. */
  before?: string
}

/** Folders of fakes not removed yet: each may hold a copy of the server binary. */
const made: string[] = []

/** Removes every fake's folder. Call it after the sessions stopped. */
export function removeFakes(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
}

export function fakeSsh(options: FakeSshOptions = {}): FakeSsh {
  // The real path, as the server reports folders (macOS: /private/var).
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "vstui-fake-ssh-")))
  made.push(dir)
  const home = join(dir, "home")
  const bin = join(dir, "bin")
  mkdirSync(home)
  mkdirSync(bin)
  const log = join(dir, "calls.log")
  writeFileSync(log, "")
  if (options.uname) {
    const { os, arch } = options.uname
    writeFileSync(join(bin, "uname"), `#!/bin/sh\nif [ "$1" = -m ]; then echo ${arch}; else echo ${os}; fi\n`)
    chmodSync(join(bin, "uname"), 0o755)
  }
  const script = `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
${options.before ?? ""}
while [ $# -gt 0 ]; do
  case "$1" in
    -o|-F|-p) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
shift
export HOME='${home}'
unset VSTUI_CONFIG_DIR XDG_CONFIG_HOME
PATH='${bin}':$PATH
cd "$HOME" || exit 1
exec sh -c "$*"
`
  const path = join(dir, "ssh")
  writeFileSync(path, script)
  chmodSync(path, 0o755)
  return { path, home, calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean) }
}
