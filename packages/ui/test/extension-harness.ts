// Test helpers: an extension host in this process behind the real UI-side
// service and the real server, with a fake workbench.

import type { BufferState, SettingsResult } from "@vstui/protocol"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { HostConnection, HostLauncher, UiPeer } from "../src/extensions/client"
import { ExtensionHost, type HostPeer } from "../src/extensions/host"
import { Peer } from "../src/extensions/peer"
import { ExtensionsService, type PickRequest, type WorkbenchPort } from "../src/extensions/service"
import { spawnServer, type ServerProcess } from "../src/rpc"
import { sampleExtension } from "./zip-writer"

const SERVER = join(import.meta.dir, "../../../target/debug/vstui-server")

/** A launcher that runs the host in this process. */
export function inProcess(): { launcher: HostLauncher; hosts: ExtensionHost[] } {
  const hosts: ExtensionHost[] = []
  const launcher = (): HostConnection => {
    let hostPeer: HostPeer | null = null
    const uiPeer: UiPeer = new Peer((line) => queueMicrotask(() => hostPeer?.receive(line)))
    hostPeer = new Peer((line) => queueMicrotask(() => uiPeer.receive(line)))
    hosts.push(new ExtensionHost(hostPeer))
    return { peer: uiPeer, exited: new Promise(() => {}), kill: () => {} }
  }
  return { launcher, hosts }
}

export class FakePort implements WorkbenchPort {
  tabList: BufferState[] = []
  flashes: string[] = []
  picks: PickRequest[] = []
  /** Answers for the next pickers, in order; none left means closed. */
  answers: (number[] | string | null)[] = []
  builtins: { command: string; args: unknown[] }[] = []
  settings: SettingsResult[] = []
  shown: number[] = []
  clip = ""
  opened: string[] = []
  trust = true

  queue<T>(task: () => Promise<T>): Promise<T> {
    return task()
  }
  flash(text: string): void {
    this.flashes.push(text)
  }
  async pick(request: PickRequest): Promise<number[] | string | null> {
    this.picks.push(request)
    return this.answers.shift() ?? null
  }
  textSize() {
    return { width: 80, height: 20 }
  }
  tabs(): BufferState[] {
    return this.tabList
  }
  update(state: BufferState): void {
    const i = this.tabList.findIndex((t) => t.bufferId === state.bufferId)
    if (i >= 0) this.tabList[i] = state
  }
  async showBuffer(state: BufferState): Promise<void> {
    this.shown.push(state.bufferId)
    if (!this.tabList.some((t) => t.bufferId === state.bufferId)) this.tabList.push(state)
  }
  clipboardRead(): string {
    return this.clip
  }
  clipboardWrite(text: string): void {
    this.clip = text
  }
  async executeBuiltin(command: string, args: unknown[]): Promise<unknown> {
    this.builtins.push({ command, args })
    if (command === "setContext") return null
    throw new Error(`command '${command}' not found`)
  }
  builtinCommands(): string[] {
    return ["workbench.action.files.save"]
  }
  async settingsChanged(result: SettingsResult): Promise<void> {
    this.settings.push(result)
  }
  changed(): void {}
  openExternal(uri: string): boolean {
    this.opened.push(uri)
    return true
  }
  trusted(): boolean {
    return this.trust
  }
}

export type Rig = {
  root: string
  config: string
  extensionsDir: string
  server: ServerProcess
  port: FakePort
  service: ExtensionsService
  host: () => ExtensionHost
  stop: () => Promise<void>
}

/** Writes an extension folder as installed, with `main` as its extension.js. */
export function writeExtension(extensionsDir: string, options: Parameters<typeof sampleExtension>[0]): string {
  const { name = "hello", publisher = "test", version = "1.0.0" } = options
  const dir = join(extensionsDir, `${publisher}.${name}-${version}`.toLowerCase())
  for (const [file, text] of Object.entries(sampleExtension(options))) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  return dir
}

/** A server on a temp workspace, the service, and a host in this process. */
export async function rig(
  options: {
    files?: Record<string, string>
    userSettings?: string
    before?: (extensionsDir: string) => void
    launcher?: (logDir: string) => HostLauncher
    /** Shorter limits for tests of a host that stops answering. */
    limits?: { activationMs?: number; commandMs?: number; providerMs?: number }
  } = {},
): Promise<Rig> {
  const root = mkdtempSync(join(tmpdir(), "vstui-ext-ws-"))
  for (const [name, text] of Object.entries(options.files ?? {})) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  const config = mkdtempSync(join(tmpdir(), "vstui-ext-config-"))
  if (options.userSettings) writeFileSync(join(config, "settings.json"), options.userSettings)
  const extensionsDir = mkdtempSync(join(tmpdir(), "vstui-ext-dir-"))
  options.before?.(extensionsDir)
  const server = spawnServer(SERVER, root, join(config, "server.log"), { VSTUI_CONFIG_DIR: config })
  const init = await server.client.call("initialize", {})
  const port = new FakePort()
  const local = inProcess()
  const hosts = local.hosts
  const launcher = options.launcher?.(config) ?? local.launcher
  const service = new ExtensionsService(server.client, init.root, port, { launcher, extensionsDir, ...options.limits })
  return {
    root: init.root,
    config,
    extensionsDir,
    server,
    port,
    service,
    host: () => hosts.at(-1)!,
    stop: async () => {
      await service.stop()
      await server.stop()
    },
  }
}

/** Starts the service with the server's settings and waits for startup activations. */
export async function start(r: Rig): Promise<void> {
  await r.service.start(await r.server.client.call("settings/get", {}))
  await r.host()?.started
  await Bun.sleep(5)
}

/** Waits until `pred` holds. */
export async function until(pred: () => boolean, what: string, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (pred()) return
    await Bun.sleep(5)
  }
  throw new Error(`never: ${what}`)
}
