// Whether a process still runs, for tests that check that vstui stopped
// what it started. `process.kill(pid, 0)` is not enough: it also finds a
// zombie, a process that ended but whose parent has not collected it yet.
// On Linux, `bun test` adopts the orphans of the processes it started (to
// end dangling ones after a test), so a killed grandchild stays a zombie
// under it for a while.

/** The `ps` state of `pid`: empty when there is no such process. */
function state(pid: number): string {
  return Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]).stdout.toString().trim()
}

/** Whether `pid` is a process that still runs: false when it is gone or a
 * zombie. */
export function running(pid: number): boolean {
  const s = state(pid)
  return s !== "" && !s.startsWith("Z")
}

/** `pid`, its parent, group, state and program, for a failure's message;
 * "gone" when there is no such process. */
export function processInfo(pid: number): string {
  const out = Bun.spawnSync(["ps", "-o", "pid=,ppid=,pgid=,stat=,comm=", "-p", String(pid)]).stdout.toString().trim()
  return out || "gone"
}
