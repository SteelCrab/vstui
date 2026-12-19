import { expect, test } from "bun:test"
import { join } from "node:path"

const main = join(import.meta.dir, "../src/main.ts")
const helper = join(import.meta.dir, "../src/kitty-graphics.ts")
const probe = /\x1b_Gi=(\d+),s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\/

// Verify raw mode and echo from outside the child, even on a rejected launch.
async function terminal(response: "split" | "error" | "unrelated" | "timeout" | "interrupt") {
  const command = response === "split"
    ? ["-e", 'const { supportsKittyGraphics } = await import(' + JSON.stringify(helper) + '); process.exit(await supportsKittyGraphics() ? 0 : 1)']
    : [main, "--locale", "en"]
  const shell = 'before=$(stty -g); "$@"; code=$?; [ "$before" = "$(stty -g)" ] || exit 70; exit "$code"'
  let output = ""
  let queried = false
  const proc = Bun.spawn(["sh", "-c", shell, "test", process.execPath, ...command], {
    env: { ...process.env, TERM: response === "split" ? "xterm" : "xterm-kitty", TERM_PROGRAM: "kitty" },
    terminal: {
      cols: 80, rows: 24,
      data: (tty, data) => {
        output += Buffer.from(data).toString()
        const match = probe.exec(output)
        if (!match || queried) return
        queried = true
        const prefix = "\x1b_Gi=" + match[1] + ";"
        if (response === "split") {
          tty.write("\x1b[?1u" + prefix + "O")
          setTimeout(() => tty.write("K\x1b\\"), 20)
        } else if (response === "error") tty.write(prefix + "EINVAL:unsupported\x1b\\")
        else if (response === "unrelated") tty.write("\x1b[?1u\x1b[?1;4c\x1b_Gi=0;OK\x1b\\")
        else if (response === "interrupt") tty.write("\x03")
      },
    },
  })
  const deadline = setTimeout(() => proc.terminal?.close(), 5000)
  try {
    const status = await proc.exited
    expect(queried).toBe(true)
    expect(status).not.toBe(70)
    return { status, output }
  } finally {
    clearTimeout(deadline)
    if (proc.terminal && !proc.terminal.closed) proc.terminal.close()
  }
}

test("a matching graphics reply works across reads even under a generic TERM", async () => {
  expect((await terminal("split")).status).toBe(0)
})

for (const mode of ["error", "unrelated", "timeout", "interrupt"] as const) {
  test("a Kitty name alone cannot open the workspace on " + mode, async () => {
    const { status, output } = await terminal(mode)
    expect(status).toBe(1)
    expect(output).toContain("Kitty graphics protocol")
    expect(output).not.toContain("\x1b[?1049h")
  }, 8000)
}

test("redirected UI output fails before probing while help and argument errors stay usable", () => {
  const launch = (...args: string[]) => Bun.spawnSync([process.execPath, main, "--locale", "en", ...args], { stdin: "ignore" })
  const version = launch("--version")
  expect(version.exitCode).toBe(0)
  expect(version.stdout.toString().trim()).toBe("vstui " + require("../package.json").version)
  expect(launch("--text").exitCode).toBe(1)
  const redirected = launch()
  expect(redirected.exitCode).toBe(1)
  expect(redirected.stdout.byteLength).toBe(0)
  expect(redirected.stderr.toString()).toContain("Kitty graphics protocol")
  const help = launch("--help")
  expect(help.exitCode).toBe(0)
  expect(help.stdout.toString()).toContain("Usage:")
  expect(help.stdout.toString()).not.toMatch(probe)
  const invalid = launch("--bogus")
  expect(invalid.stderr.toString()).toContain("Unknown option")
  expect(invalid.stderr.toString()).not.toContain("Kitty graphics protocol")
})
