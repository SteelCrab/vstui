// The app: one terminal window that shows a local folder or a folder on a
// remote host, and switches between them. It owns the renderer's content,
// the servers, and the workbench of the folder shown.

import type { CliRenderer } from "@opentui/core"
import { existsSync, statSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import type { Conversations } from "./agent-workspace"
import { AppUpdates } from "./app-updates"
import { ProviderUpdates } from "./provider-updates"
import type { ReleaseRequest, Updater } from "./update"
import type { LaunchTarget } from "./cli"
import { processLauncher, type HostLauncher } from "./extensions/client"
import { extensionsDir } from "./extensions/store"
import { t } from "./l10n"
import { configDir, useLocale } from "./locale"
import { Onboarding } from "./onboarding"
import type { Icons } from "./panels"
import { spawnServer, type ServerProcess } from "./rpc"
import { connectRemote, RemoteError, type RemoteSession } from "./ssh"
import { Workbench, type Clipboard, type OpenEditors } from "./workbench"

export type AppOptions = {
  releaseRequest?: ReleaseRequest
  /** Local server and fallback for compatible remote hosts. */
  serverBinary: string
  update?: Updater
  /** The local folder: the one shown while a remote start connects, and
   * the one Close Remote Connection returns to when the start was remote. */
  localFolder: string
  /** Where server logs go. */
  logDir: string
  /** Adds to the environment of local servers. */
  env?: Record<string, string>
  /** Called once the servers stopped after Quit. */
  onQuit: () => void
  icons?: Icons
  clipboard?: Clipboard
  /** Where extensions live and how each window starts its extension host;
   * `false` runs none. By default `VSTUI_EXTENSIONS_DIR` or
   * ~/.vstui/extensions, and a host process per window, on this machine
   * also for a remote folder. */
  extensions?: { dir: string; launcher?: HostLauncher } | false
  /** The argv.json Configure Display Language writes; see `argvPath`. */
  argvFile?: string
  /** A message for the first window, such as why the display language is English. */
  notice?: string | null
}

/** The folder shown and the server behind it. */
export type Session = {
  /** What was asked for. A remote path is the folder the server opened. */
  target: LaunchTarget
  server: ServerProcess
  root: string
  maxConcurrentChats?: number
  agentResume?: boolean
  /** Set while the app stops the server: its exit is no dropped connection. */
  closing: boolean
  /** A remote connection that comes back after a drop. */
  link?: Pick<RemoteSession, "onState" | "retryNow">
}

/** The workspace folder and the file to open, for a local path. */
function localTarget(path: string): { root: string; file?: string } {
  const full = resolve(path)
  if (existsSync(full) && statSync(full).isDirectory()) return { root: full }
  return { root: dirname(full), file: full }
}

export class App {
  private session: Session | null = null
  private readonly projectChats = new Map<string, Conversations>()
  private workbench: Workbench | null = null
  /** A local server that is never initialized: SSH hosts, recent remote
   * folders and the remote.SSH settings, also in a remote window. */
  private helper: ServerProcess | null = null
  private logs = 0
  /** The folder a switch under way opens; another switch is refused. */
  private switching: LaunchTarget | null = null
  /** Cancels the connection under way, at quit. */
  private connecting: AbortController | null = null
  private quitting = false
  /** Stopping every server, from the first quit or terminate on. */
  private stopping: Promise<void> | null = null
  /** Every server that runs, also one not shown (yet): `terminate` kills
   * what is left of them. */
  private readonly running = new Set<ServerProcess>()
  /** Every window whose extension host may still run. */
  private readonly windows = new Set<Workbench>()
  /** Where Close Remote Connection goes. */
  private localFolder: string
  /** A message for the next window to show. */
  private notice: string | null
  private onboarding?: Onboarding
  private readonly updates?: AppUpdates
  private readonly providerUpdates = new ProviderUpdates()

  constructor(
    private readonly renderer: CliRenderer,
    private readonly options: AppOptions,
  ) {
    this.localFolder = options.localFolder
    this.notice = options.notice ?? null
    if (options.update) {
      this.updates = new AppUpdates(options.update, configDir({ ...process.env, ...options.env }),
        (text, error) => this.workbench?.notify(text, error), () => this.workbench?.updateChanged())
    }
  }

  /** The folder shown; null before start and after quit. */
  get current(): Session | null {
    return this.session
  }

  /** Shows the first window. A remote folder opens from the local folder's
   * window, so the progress shows and Quit works while it connects; if it
   * cannot be opened, the local window stays with the error. */
  async start(target: LaunchTarget): Promise<void> {
    const { root, file } = localTarget(target.kind === "local" ? (target.path ?? this.localFolder) : this.localFolder)
    if (target.kind === "local" && !file && !target.original) {
      this.onboarding = new Onboarding(configDir({ ...process.env, ...this.options.env }))
    }
    this.helper = this.spawn(this.options.localFolder, "helper")
    const session = await this.openLocal(root)
    this.localFolder = session.root
    const diff = target.kind === "local" && target.original && target.path
      ? { original: resolve(target.original), modified: resolve(target.path) } : undefined
    if (diff) await this.show(session, { files: [], active: null, diff })
    else await this.show(session, file ? { files: [file], active: file } : undefined)
    if (target.kind === "remote") void this.switchTo(target)
  }

  /** Shows the same folder again in a new window in the display language
   * `locale`, with `open`'s files, as VS Code restarts to change its
   * language. The window asked about unsaved changes already. */
  async restart(locale: string, open: OpenEditors): Promise<void> {
    const session = this.session
    if (!session) return
    await this.switchTo(session.target, { open, locale })
  }

  /** Shows `target` in place of the current folder. The current window stays
   * until the new folder is open, so a failure leaves it working. A restart
   * gives the display language and the files to open. */
  async switchTo(target: LaunchTarget, restart?: { open: OpenEditors; locale: string }): Promise<void> {
    const notify = (text: string, error: boolean) => this.workbench?.notify(text, error)
    if (this.quitting) return
    if (this.switching) {
      const busy = this.switching
      return notify(busy.kind === "remote" ? t("Already connecting to {0}…", busy.host) : t("Already opening the local folder…"), false)
    }
    this.switching = target
    const connecting = new AbortController()
    this.connecting = connecting
    try {
      const next =
        target.kind === "local"
          ? await this.openLocal(localTarget(target.path ?? this.localFolder).root)
          : await this.openRemote(target.host, target.path, (text) => notify(text, false), connecting.signal)
      // Edits may have come in while it connected: ask about them again. A
      // restart asked right before: only edits made since then are asked
      // about.
      if (this.quitting || !(await (this.workbench?.confirmLeave(restart !== undefined) ?? true)) || this.quitting) {
        await next.server.stop()
        return
      }
      // The tabs as they are now: one may have opened meanwhile.
      const open = restart && (this.workbench?.openEditors() ?? restart.open)
      await this.close()
      if (restart) this.notice = useLocale(restart.locale)
      await this.show(next, open, target.kind === "local" ? target : undefined)
    } catch (e) {
      if (!this.quitting) notify(message(e), true)
    } finally {
      this.switching = null
      this.connecting = null
    }
  }

  /** Stops every server, then calls `onQuit`. Only the first call does. */
  async quit(): Promise<void> {
    if (this.quitting) return
    await this.stopAll()
    this.options.onQuit()
  }

  /** Ends without a question, because the terminal went away or a signal
   * asks to: unsaved changes are lost (there is no hot exit). The servers
   * and extension hosts get `graceMs` to stop as at Quit; whatever still
   * runs then is killed. Does not call `onQuit`: the caller exits. */
  async terminate(graceMs: number): Promise<void> {
    await Promise.race([this.stopAll(), Bun.sleep(graceMs)])
    for (const server of this.running) server.kill("SIGKILL")
    for (const window of this.windows) window.kill()
  }

  /** Stops every server and window, once. */
  private stopAll(): Promise<void> {
    this.stopping ??= (async () => {
      this.quitting = true
      this.providerUpdates.stop()
      this.connecting?.abort()
      const helper = this.helper
      this.helper = null
      await Promise.all([this.close(), helper?.stop(), this.updates?.stop()])
    })()
    return this.stopping
  }

  /** Starts a local server in `cwd`; `running` has it until it exits. */
  private spawn(cwd: string, kind: string): ServerProcess {
    const server = spawnServer(this.options.serverBinary, cwd, this.logPath(kind), this.options.env)
    this.track(server)
    return server
  }

  private track(server: ServerProcess): void {
    this.running.add(server)
    void server.exited.then(() => this.running.delete(server))
  }

  private logPath(kind: string): string {
    return join(this.options.logDir, `vstui-${kind}-${process.pid}-${++this.logs}.log`)
  }

  private async openLocal(root: string): Promise<Session> {
    const server = this.spawn(root, "server")
    try {
      const init = await server.client.call("initialize", { root })
      return { target: { kind: "local", path: init.root }, server, root: init.root, maxConcurrentChats: init.maxConcurrentChats, agentResume: init.agentResume, closing: false }
    } catch (e) {
      await server.stop()
      throw e
    }
  }

  private async openRemote(host: string, path: string, onProgress: (text: string) => void, signal?: AbortSignal): Promise<Session> {
    const helper = this.helper!.client
    const settings = await helper.call("remote/settings", {})
    const server = await connectRemote({
      host,
      path,
      settings,
      localServer: this.options.serverBinary,
      releaseRequest: this.options.releaseRequest,
      logPath: this.logPath("ssh"),
      onProgress,
      signal,
    })
    this.track(server)
    const root = server.init.root
    // A full settings folder is no reason to fail the connection.
    await helper.call("remote/addRecent", { host, path: root }).catch(() => {})
    return {
      target: { kind: "remote", host, path: root }, server, root, maxConcurrentChats: server.init.maxConcurrentChats,
      agentResume: server.init.agentResume, closing: false, link: server,
    }
  }

  /** Takes down the window, then stops its extension host and its server. */
  private async close(): Promise<void> {
    const session = this.session
    const workbench = this.workbench
    workbench?.destroy()
    this.workbench = null
    this.session = null
    if (session) session.closing = true
    await Promise.all([workbench?.dispose().then(() => this.windows.delete(workbench)), session?.server.stop()])
  }

  /** The extensions of a new window. */
  private extensions(): { dir: string; launcher: HostLauncher } | false {
    const options = this.options.extensions
    if (options === false) return false
    return { dir: options?.dir ?? extensionsDir(), launcher: options?.launcher ?? processLauncher(this.logPath("extensions")) }
  }

  /** Builds the window of `session`, with `open`'s files. */
  private async show(session: Session, open?: OpenEditors, project?: Extract<LaunchTarget, { kind: "local" }>): Promise<void> {
    this.session = session
    const target = session.target
    if (target.kind === "local") this.localFolder = session.root
    const remote = target.kind === "remote" ? { host: target.host, path: session.root } : null
    const workbench = new Workbench(this.renderer, session.server.client, session.root, {
      onQuit: () => void this.quit(),
      projectChats: this.projectChats,
      maxConcurrentChats: session.maxConcurrentChats,
      agentResume: session.agentResume,
      remoteConfigDir: remote ? configDir({ ...process.env, ...this.options.env }) : undefined,
      onboarding: this.onboarding,
      updates: remote ? undefined : this.updates,
      providerUpdates: remote ? undefined : this.providerUpdates,
      skillEnv: this.options.env,
      initialChatId: project?.chatId,
      projectTab: project?.projectTab,
      onSwitch: (to) => void this.switchTo(to),
      onReconnectNow: () => session.link?.retryNow(),
      onRestart: (locale, editors) => void this.restart(locale, editors),
      argvFile: this.options.argvFile,
      remote,
      local: this.helper!.client,
      icons: this.options.icons,
      clipboard: this.options.clipboard,
      extensions: this.extensions(),
    })
    this.workbench = workbench
    this.windows.add(workbench)
    if (remote) {
      void session.server.exited.then(() => {
        if (!session.closing && this.session === session) workbench.disconnected()
      })
      session.link?.onState((state) => {
        if (session.closing || this.session !== session) return
        if (state.kind === "reconnecting") workbench.reconnecting()
        else if (state.kind === "connected") workbench.reconnected()
      })
    }
    try {
      this.renderer.setTerminalTitle(`${basename(session.root)}${remote ? ` [SSH: ${remote.host}]` : ""} - vstui`)
    } catch {
      // A renderer without a terminal session (tests) has no title.
    }
    await workbench.start(open && { ...open, home: true })
    const notice = this.notice
    this.notice = null
    if (notice) workbench.notify(notice, true)
  }
}

function message(e: unknown): string {
  if (e instanceof RemoteError) return e.message
  return e instanceof Error ? e.message : String(e)
}
