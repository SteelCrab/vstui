// Temp folders of the UI tests. Every folder made here is removed when the
// test run ends, also after a failed or timed-out test, so a run leaves
// nothing in the system temp folder: under bun test by the preload (see
// preload.ts), in any other process at its exit.

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const made: string[] = []

/** A new empty folder in the system temp folder, named `prefix` and a
 * random suffix; it is removed when the test run ends. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  made.push(dir)
  return dir
}

/** Removes every folder `tempDir` made. A server or shell that still runs
 * may hold files in one: removal goes on with the others. */
export function removeTempDirs(): void {
  for (const dir of made.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 2 })
    } catch {
      // A file still in use: the rest are removed.
    }
  }
}

process.on("exit", removeTempDirs)
