import { expect, test } from "bun:test"
import { processInfo, running } from "./process"

test("a zombie does not run: ended, though its parent has not collected it", async () => {
  // `sleep 0` ends at once; its parent, the shell, becomes `sleep 3` and
  // never collects it, so it stays a zombie until `sleep 3` ends.
  const parent = Bun.spawn(["/bin/sh", "-c", "sleep 0 & echo $!; exec sleep 3"], { stdout: "pipe" })
  const reader = parent.stdout.getReader()
  const { value } = await reader.read()
  reader.releaseLock()
  const zombie = Number(new TextDecoder().decode(value).trim())
  try {
    const deadline = Date.now() + 2000
    while (Date.now() < deadline && !processInfo(zombie).includes("Z")) await Bun.sleep(10)
    // The check the tests used before: it still finds the zombie.
    expect(() => process.kill(zombie, 0)).not.toThrow()
    expect(running(zombie)).toBe(false)
    expect(running(parent.pid)).toBe(true)
  } finally {
    parent.kill("SIGKILL")
    await parent.exited
  }
  expect(running(parent.pid)).toBe(false)
  expect(processInfo(parent.pid)).toBe("gone")
})
