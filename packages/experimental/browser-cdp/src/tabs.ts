/** Tabs of one browser: lifecycle, navigation gate, and what each page logged and requested. @module */

import type { CdpConnection } from './cdp.ts'
import type { DialogDecision, PageDialog } from './dialogs.ts'
import { BrowserError } from './error.ts'
import { isLoopbackHost, parseSiteUrl, type Refusal, type SitePolicy } from './policy.ts'
import type { BrowserTabView } from './types.ts'

/** Page area in CSS pixels. */
export interface Viewport {
  readonly width: number
  readonly height: number
}

/** Bounds of the tabs and of what each one keeps. */
export interface TabLimits {
  readonly maxTabs: number
  /** Longest wait for a new tab. */
  readonly operationTimeoutMs: number
  readonly maxConsoleEntries: number
  readonly maxNetworkEntries: number
}

/** One console message, page exception, or browser log line. */
export interface ConsoleEntry {
  readonly level: string
  readonly text: string
  readonly at: number
}

/** One request a page made. */
export interface NetworkEntry {
  readonly requestId: string
  readonly method: string
  readonly url: string
  readonly type: string
  status?: number
  /** Why the request failed. */
  failure?: string
}

/** What a caller sees of one tab. */
export interface TabInfo {
  readonly id: string
  readonly url: string
  readonly title: string
  readonly loading: boolean
  readonly status?: number
}

/** A refused move of the main page, kept until the next navigation. */
export interface RefusedNavigation extends Refusal {
  readonly url: string
}

/** Milestone a navigation waits for. */
export type NavigationMilestone = 'commit' | 'DOMContentLoaded' | 'load'

/** Site decisions the tabs need. */
export type TabPolicy = Pick<SitePolicy, 'admitNavigation' | 'refuseSite'>

/** Decides about a dialog. The signal ends when the dialog is gone or the call that caused it was canceled. */
export type DialogAnswerer = (dialog: PageDialog, signal: AbortSignal) => Promise<DialogDecision>

/** Questions one tab may cause during one call, or between two of them. A page could otherwise ask without end. */
const MAX_DIALOG_QUESTIONS = 3

/** Embedded documents with a process of their own that are followed per tab. */
const MAX_FRAME_SESSIONS = 30

/** Longest console text or URL kept; pages control both. */
const MAX_ENTRY_TEXT = 2_000

/** One open tab. Only {@link BrowserTabs} changes it. */
export class Tab {
  /** Address of the page shown. */
  url = 'about:blank'
  /** Title of the page shown. */
  title = ''
  /** Whether the page is still loading. */
  loading = false
  /** HTTP status of the page, when it came from a server. */
  status: number | undefined
  /** Grows with every new main document, so data read from an older one can be recognized. */
  generation = 0
  /** Last move to another site that was refused, until it is reported. */
  refused: RefusedNavigation | undefined
  /** Size of the page area. */
  viewport: Viewport
  /** Console messages and script errors, oldest first. */
  readonly console: ConsoleEntry[] = []
  /** Requests, oldest first. */
  readonly network: NetworkEntry[] = []
  /** Dialogs the page opened and what became of them, and blocked downloads, until they are reported. */
  readonly dialogs: string[] = []
  /** The dialog the user is asked about. It blocks the page. */
  openDialog: { readonly settled: Promise<void>; readonly end: () => void } | undefined
  /** Questions this tab caused since the last call began. */
  dialogQuestions = 0
  /** Embedded documents that run in a process of their own, by the session that answers for them. */
  readonly frameSessions = new Map<string, FrameSession>()
  /** Milestones the current main document reached. */
  readonly milestones = new Set<string>()
  /** Chromium's id of the current document load. */
  loaderId = ''
  /** Address the caller is opening. Only a request for exactly this address counts as started by the caller. */
  callerUrl: string | undefined
  /** Address the gate last let through, until its page arrives. */
  admittedUrl: string | undefined
  /** Last main request, to recognize its redirects. */
  mainRequest: { id: string; url: string } | undefined
  /** Set when the browser blocked a download during the current navigation so waiters stop immediately. */
  downloadBlocked: string | undefined
  /** Set when the current main-document network request failed before committing. */
  mainFailed: string | undefined

  /**
   * @param id - short id shown to callers.
   * @param targetId - Chromium's target, which is also the id of its main frame.
   * @param sessionId - protocol session attached to the target.
   * @param openerId - target that opened this one.
   * @param viewport - initial page area.
   */
  constructor(
    readonly id: string,
    readonly targetId: string,
    readonly sessionId: string,
    readonly openerId: string | undefined,
    viewport: Viewport,
  ) {
    this.viewport = viewport
  }

  /**
   * Describe the tab.
   * @returns a copy that later changes do not affect.
   */
  info(): TabInfo {
    return {
      id: this.id,
      url: this.url,
      title: this.title,
      loading: this.loading,
      ...this.status === undefined ? {} : { status: this.status },
    }
  }
}

type AttachedTarget = {
  sessionId: string
  targetInfo: { targetId: string; type: string; url: string; title: string; openerId?: string; browserContextId?: string }
}

/** Every tab of one browser. */
export class BrowserTabs {
  private readonly tabs = new Map<string, Tab>()
  private readonly attached = new Map<string, PromiseWithResolvers<Tab>>()
  private readonly listeners = new Set<() => void>()
  private nextId = 0
  private lastUsed = ''
  private answerer: DialogAnswerer | undefined
  /** Cancellation of the call that uses the browser now. */
  private operation: AbortSignal | undefined
  /** Pages being prepared, which count toward the limit before they are listed. */
  private readonly preparing = new Set<string>()
  /** Chromium's first page. It stays open and unlisted, because closing the last page can end the browser. */
  private anchor: string | undefined
  /** Calls of {@link create} that do not know their page's id yet. */
  private creating = 0
  /** Pages refused in the meantime, for such a call to find. */
  private readonly refusedPages = new Map<string, unknown>()

  private constructor(
    private readonly connection: CdpConnection,
    private readonly policy: TabPolicy,
    private readonly limits: TabLimits,
    private readonly viewport: Viewport,
    private readonly contextId: string | undefined,
  ) {}

  /**
   * Take control of a started browser. Every page, including one a page opens, waits until the navigation gate covers it.
   * @param connection - the browser's connection.
   * @param policy - decides where a tab may go.
   * @param limits - bounds of tabs and their records.
   * @param viewport - page area of new tabs.
   * @param contextId - browser context to stay in; pages outside it belong to somebody else.
   * @returns the tab owner.
   */
  static async open(
    connection: CdpConnection,
    policy: TabPolicy,
    limits: TabLimits,
    viewport: Viewport,
    contextId?: string,
  ): Promise<BrowserTabs> {
    const tabs = new BrowserTabs(connection, policy, limits, viewport, contextId)
    connection.on(undefined, (method, params) => { tabs.browserEvent(method, params) })
    if (contextId === undefined) {
      const { targetInfos } = await connection.send('Target.getTargets') as { targetInfos: AttachedTarget['targetInfo'][] }
      tabs.anchor = targetInfos.find(target => target.type === 'page')?.targetId
    }
    await connection.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true, ...tabs.context })
    await connection.send('Target.setDiscoverTargets', { discover: true })
    await connection.send('Target.setAutoAttach', {
      autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }],
    })
    return tabs
  }

  private get context(): { browserContextId?: string } {
    return this.contextId === undefined ? {} : { browserContextId: this.contextId }
  }

  /**
   * Observe any change of any tab.
   * @param listener - called after the change.
   * @returns the disposer.
   */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Choose who decides about `confirm` and `prompt` dialogs. Without one they are dismissed.
   * @param answerer - asked once for each dialog.
   */
  answerDialogs(answerer: DialogAnswerer): void {
    this.answerer = answerer
  }

  /**
   * Tie dialogs to the call that uses the browser from now on, so that canceling it dismisses them.
   * @param signal - cancellation of the call.
   * @returns ends the tie.
   */
  begin(signal: AbortSignal): () => void {
    this.operation = signal
    this.allowDialogQuestions()
    return () => { if (this.operation === signal) this.operation = undefined }
  }

  /** Let every tab cause questions again, because somebody used the browser. */
  allowDialogQuestions(): void {
    for (const tab of this.tabs.values()) tab.dialogQuestions = 0
  }

  /**
   * Run a callback after a delay that does not pass while the user decides about a dialog of the tab.
   * @param tab - open tab.
   * @param delayMs - time until the callback.
   * @param expire - called once.
   * @returns cancels the callback.
   */
  timer(tab: Tab, delayMs: number, expire: () => void): () => void {
    return this.connection.timer(tab.sessionId, delayMs, expire)
  }

  /**
   * List open tabs, oldest first.
   * @returns a description of each tab.
   */
  list(): TabInfo[] {
    return [...this.tabs.values()].map(tab => tab.info())
  }

  /**
   * Tell whether a tab is still open.
   * @param tab - tab of this browser.
   * @returns whether it is.
   */
  has(tab: Tab): boolean {
    return this.tabs.get(tab.id) === tab
  }

  /** The open tab used last, or the newest one when that is gone. */
  get current(): Tab | undefined {
    return this.tabs.get(this.lastUsed) ?? [...this.tabs.values()].at(-1)
  }

  /**
   * Make a tab the one viewers follow.
   * @param tab - open tab.
   */
  use(tab: Tab): void {
    if (this.lastUsed === tab.id) return
    this.lastUsed = tab.id
    this.changed()
  }

  /**
   * Every open tab as viewers see it.
   * @returns views, oldest first.
   */
  views(): BrowserTabView[] {
    return [...this.tabs.values()].map(({ id, url, title, loading, viewport, refused }) => ({
      id, url, title, loading, ...viewport, ...refused === undefined ? {} : { refused: { url: refused.url, code: refused.code } },
    }))
  }

  /**
   * Forget the refused moves of a tab once somebody learned of them.
   * @param tab - open tab.
   * @returns the last refused move.
   */
  takeRefused(tab: Tab): RefusedNavigation | undefined {
    const { refused } = tab
    if (refused === undefined) return undefined
    tab.refused = undefined
    this.changed()
    return refused
  }

  /** Read every tab's title again. Chromium does not announce each change of one. */
  async refreshTitles(): Promise<void> {
    const { targetInfos } = await this.connection.send('Target.getTargets') as { targetInfos: AttachedTarget['targetInfo'][] }
    let changed = false
    for (const info of targetInfos) changed = this.retitle(info) || changed
    if (changed) this.changed()
  }

  private retitle(info: AttachedTarget['targetInfo']): boolean {
    const tab = this.byTarget(info.targetId)
    const title = info.title.slice(0, MAX_ENTRY_TEXT)
    if (tab === undefined || tab.title === title) return false
    tab.title = title
    return true
  }

  /**
   * Look up an open tab.
   * @param id - tab id.
   * @returns the live tab, or undefined.
   */
  find(id: string): Tab | undefined {
    return this.tabs.get(id)
  }

  /**
   * Find an open tab.
   * @param id - tab id.
   * @returns the live tab.
   * @throws {BrowserError} `TAB_GONE`.
   */
  get(id: string): Tab {
    const tab = this.find(id)
    if (tab === undefined) throw new BrowserError(`No open tab has the id ${id}. List the tabs to see the current ones.`, 'TAB_GONE')
    return tab
  }

  /**
   * Open an empty tab in its own window. Tabs that share a window stop drawing when another one is in front.
   * @param signal - cancellation. A tab that opens after it is closed again.
   * @returns the new tab.
   * @throws {BrowserError} `CDP_FAILED` at the limit, or `CDP_TIMEOUT`.
   */
  async create(signal?: AbortSignal): Promise<Tab> {
    if (this.tabs.size >= this.limits.maxTabs) {
      throw new BrowserError(`${this.limits.maxTabs} tabs are open, which is the limit. Close one first.`, 'CDP_FAILED')
    }
    signal?.throwIfAborted()
    const opening = this.openPage()
    const ended = Promise.withResolvers<never>()
    const cancel = (): void => {
      const reason: unknown = signal?.reason
      ended.reject(reason instanceof Error ? reason : new DOMException('browser operation canceled', 'AbortError'))
    }
    const { operationTimeoutMs } = this.limits
    const timer = setTimeout(() => {
      ended.reject(new BrowserError(`The browser did not open a tab within ${operationTimeoutMs} ms`, 'CDP_TIMEOUT'))
    }, operationTimeoutMs)
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      return await Promise.race([opening, ended.promise])
    } catch (error: unknown) {
      // Nobody would use or close a tab that still opens. Closing one that failed has nothing to do.
      opening.then(tab => this.close(tab.id)).catch(() => {})
      throw error
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
  }

  /** Chromium announces the page before it answers the command, so {@link adopt} can have refused it by then. */
  private async openPage(): Promise<Tab> {
    this.creating++
    try {
      const answer = await this.connection.send('Target.createTarget', { url: 'about:blank', newWindow: true, ...this.context })
      const targetId = String(answer.targetId)
      if (this.refusedPages.has(targetId)) throw this.refusedPages.get(targetId)
      return await this.waiter(targetId).promise
    } finally {
      if (--this.creating === 0) this.refusedPages.clear()
    }
  }

  /**
   * Close a tab.
   * @param id - tab id.
   */
  async close(id: string): Promise<void> {
    const tab = this.get(id)
    await this.connection.send('Target.closeTarget', { targetId: tab.targetId })
    this.forget(tab)
  }

  /**
   * Run a protocol command in a tab.
   * @param tab - open tab.
   * @param method - protocol method.
   * @param params - its parameters.
   * @param signal - cancellation of the wait.
   * @param timeoutMs - replaces the default deadline.
   * @returns the command's result.
   */
  send(
    tab: Tab,
    method: string,
    params: Record<string, unknown> = {},
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>> {
    return this.connection.send(method, params, { sessionId: tab.sessionId, signal, timeoutMs })
  }

  /**
   * Send a command to an embedded document with a process of its own, or to the page itself.
   * @param sessionId - session of a tab or of one of its frames.
   * @param method - protocol method.
   * @param params - its parameters.
   * @param signal - cancellation.
   * @param timeoutMs - deadline instead of the default.
   * @returns the result.
   */
  sendTo(
    sessionId: string,
    method: string,
    params: Record<string, unknown> = {},
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>> {
    return this.connection.send(method, params, { sessionId, signal, timeoutMs })
  }

  /**
   * Tell whether an embedded document belongs to a site that no approval can open.
   * @param address - address of the document.
   * @returns true for a site the user blocked, the harness itself, and other sites while only local ones are allowed.
   */
  refusesSite(address: string): boolean {
    const url = siteUrl(address)
    return url !== undefined && this.policy.refuseSite(url) !== undefined
  }

  /**
   * Check that the user allowed the site of an embedded document, before something of the user goes there.
   * @param tab - tab that shows it.
   * @param address - address of the document.
   * @throws {BrowserError} the refusal. The site of the tab itself is never refused here.
   */
  assertSiteAllowed(tab: Tab, address: string): void {
    const url = siteUrl(address)
    const page = siteUrl(tab.url)
    if (url === undefined || url.origin === page?.origin) return
    const refusal = this.policy.admitNavigation(url, page !== undefined && !isLoopbackHost(page.hostname.replace(/^\[|\]$/gu, '')))
    if (refusal !== undefined) throw new BrowserError(refusal.message, refusal.code)
  }

  /**
   * Observe protocol events of a tab.
   * @param tab - open tab.
   * @param listener - receives each event.
   * @returns the disposer.
   */
  onEvent(tab: Tab, listener: (method: string, params: Record<string, unknown>) => void): () => void {
    return this.connection.on(tab.sessionId, listener)
  }

  /**
   * Open a site in a tab and wait for the page.
   * @param tab - open tab.
   * @param input - absolute HTTP(S) URL.
   * @param until - milestone to wait for.
   * @param timeoutMs - longest wait. A page that is still loading then is not an error.
   * @param signal - cancellation.
   * @throws {BrowserError} a policy refusal, or `NAVIGATION_FAILED`.
   */
  async navigate(tab: Tab, input: string, until: NavigationMilestone, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const url = parseSiteUrl(input)
    // Refuse before the browser does anything. The gate below still judges every request, redirects included.
    const refusal = this.policy.admitNavigation(url)
    if (refusal !== undefined) throw new BrowserError(refusal.message, refusal.code)
    await this.move(tab, url.href, until, timeoutMs, signal, async () => {
      const { errorText } = await this.send(tab, 'Page.navigate', { url: url.href }, signal, timeoutMs)
      if (typeof errorText === 'string' && errorText !== '') return errorText
      return undefined
    })
  }

  /**
   * Move through a tab's history or load its page again.
   * @param tab - open tab.
   * @param action - direction.
   * @param until - milestone to wait for.
   * @param timeoutMs - longest wait.
   * @param signal - cancellation.
   * @throws {BrowserError} `NAVIGATION_FAILED` when there is no such page.
   */
  async history(
    tab: Tab,
    action: 'back' | 'forward' | 'reload',
    until: NavigationMilestone,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (action === 'reload') {
      await this.move(tab, tab.url, until, timeoutMs, signal, async () => {
        await this.send(tab, 'Page.reload', {}, signal)
        return undefined
      })
      return
    }
    const { currentIndex, entries } = await this.send(tab, 'Page.getNavigationHistory', {}, signal) as {
      currentIndex: number
      entries: { id: number; url: string }[]
    }
    const entry = entries[currentIndex + (action === 'back' ? -1 : 1)]
    if (entry === undefined) throw new BrowserError(`There is no page to go ${action} to.`, 'NAVIGATION_FAILED')
    await this.move(tab, entry.url, until, timeoutMs, signal, async () => {
      await this.send(tab, 'Page.navigateToHistoryEntry', { entryId: entry.id }, signal)
      return undefined
    })
  }

  /** Start a navigation and wait until its document reaches a milestone. */
  private async move(
    tab: Tab,
    destination: string,
    until: NavigationMilestone,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    start: () => Promise<string | undefined>,
  ): Promise<void> {
    tab.refused = undefined
    tab.downloadBlocked = undefined
    tab.mainFailed = undefined
    tab.dialogQuestions = 0
    tab.callerUrl = withoutFragment(destination)
    const generation = tab.generation
    const reached = Promise.withResolvers<void>()
    const check = (): void => {
      const arrived = tab.generation !== generation && (until === 'commit' || tab.milestones.has(until))
      const stopped = tab.refused !== undefined || tab.downloadBlocked !== undefined
        || tab.mainFailed !== undefined || !this.tabs.has(tab.id)
      if (arrived || stopped) reached.resolve()
    }
    const off = this.onChange(check)
    const stopTimer = this.timer(tab, timeoutMs, () => { reached.resolve() })
    const aborted = (): void => { reached.resolve() }
    signal?.addEventListener('abort', aborted, { once: true })
    try {
      const failure = await start()
      if (failure === undefined) {
        check()
        await reached.promise
      }
      signal?.throwIfAborted()
      const refused = this.refusal(tab)
      if (refused !== undefined) throw new BrowserError(refused.message, refused.code)
      const download = this.blockedDownload(tab)
      if (download !== undefined) throw new BrowserError(`The browser blocked a file download from this address${download === '' ? '.' : ` (${download}).`}`, 'NAVIGATION_FAILED')
      const failed = this.mainFailure(tab)
      if (failure !== undefined) throw new BrowserError(`The page did not load: ${failure}`, 'NAVIGATION_FAILED')
      if (tab.generation === generation && failed !== undefined) throw new BrowserError(`The page did not load: ${failed}`, 'NAVIGATION_FAILED')
      this.get(tab.id)
      if (tab.generation === generation) throw new BrowserError(`No page arrived within ${timeoutMs} ms.`, 'CDP_TIMEOUT')
      await this.refreshTitles()
    } finally {
      off()
      stopTimer()
      signal?.removeEventListener('abort', aborted)
      tab.callerUrl = undefined
    }
  }

  /**
   * Change the page area of a tab.
   * @param tab - open tab.
   * @param viewport - new size, within the supported range.
   * @param signal - cancellation.
   */
  async resize(tab: Tab, viewport: Viewport, signal?: AbortSignal): Promise<void> {
    await this.send(tab, 'Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false }, signal)
    tab.viewport = viewport
    this.changed()
  }

  /** Read through a method, because the gate sets the field while a navigation is awaited. */
  private refusal(tab: Tab): RefusedNavigation | undefined {
    return tab.refused
  }

  private blockedDownload(tab: Tab): string | undefined {
    return tab.downloadBlocked
  }

  private mainFailure(tab: Tab): string | undefined {
    return tab.mainFailed
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private waiter(targetId: string): PromiseWithResolvers<Tab> {
    let waiter = this.attached.get(targetId)
    if (waiter === undefined) {
      this.attached.set(targetId, waiter = Promise.withResolvers<Tab>())
      // A page can open and close a popup that nobody waits for.
      waiter.promise.catch(() => {})
    }
    return waiter
  }

  private forget(tab: Tab): void {
    if (this.tabs.get(tab.id) !== tab) return
    this.tabs.delete(tab.id)
    this.attached.delete(tab.targetId)
    tab.openDialog?.end()
    for (const { stop } of tab.frameSessions.values()) stop()
    tab.frameSessions.clear()
    this.changed()
  }

  private byTarget(targetId: string): Tab | undefined {
    return [...this.tabs.values()].find(tab => tab.targetId === targetId)
  }

  private browserEvent(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'Target.attachedToTarget':
        void this.adopt(params as AttachedTarget)
        return
      case 'Target.targetDestroyed':
      case 'Target.targetCrashed': {
        const tab = this.byTarget(String(params.targetId))
        if (tab === undefined) return
        this.forget(tab)
        // A crashed page keeps its target; nothing can be done with it.
        if (method === 'Target.targetCrashed') this.connection.send('Target.closeTarget', { targetId: tab.targetId }).catch(() => {})
        return
      }
      case 'Target.targetInfoChanged': {
        if (this.retitle((params as { targetInfo: AttachedTarget['targetInfo'] }).targetInfo)) this.changed()
        return
      }
      case 'Browser.downloadWillBegin': {
        const tab = this.byTarget(String(params.frameId))
        if (tab === undefined) return
        const name = typeof params.suggestedFilename === 'string' ? params.suggestedFilename.slice(0, MAX_ENTRY_TEXT) : ''
        pushBounded(tab.dialogs, name === '' ? 'Download blocked' : `Download blocked: ${name}`, 20)
        tab.downloadBlocked = name
        this.changed()
        return
      }
      default:
        // Other browser events carry nothing the tabs need.
    }
  }

  /** Prepare a page that Chromium holds paused, then let it run. */
  private async adopt({ sessionId, targetInfo }: AttachedTarget): Promise<void> {
    const run = (method: string, params: Record<string, unknown> = {}) => this.connection.send(method, params, { sessionId })
    if (targetInfo.targetId === this.anchor) {
      await run('Runtime.runIfWaitingForDebugger').catch(() => {})
      return
    }
    if (this.contextId !== undefined && targetInfo.browserContextId !== this.contextId) {
      // Chromium cannot be asked for the pages of one context only. The others run on and are let go.
      await run('Runtime.runIfWaitingForDebugger').catch(() => {})
      await this.connection.send('Target.detachFromTarget', { sessionId }).catch(() => {})
      return
    }
    const waiter = this.waiter(targetInfo.targetId)
    this.preparing.add(targetInfo.targetId)
    try {
      if (this.tabs.size + this.preparing.size > this.limits.maxTabs) throw new BrowserError('Too many tabs are open.', 'CDP_FAILED')
      const tab = new Tab(`t${++this.nextId}`, targetInfo.targetId, sessionId, targetInfo.openerId, this.viewport)
      this.connection.on(sessionId, (method, params) => { this.pageEvent(tab, method, params) })
      // The gate must hold before the page may load anything.
      await run('Fetch.enable', { patterns: [{ resourceType: 'Document', requestStage: 'Request' }] })
      this.preparing.delete(targetInfo.targetId)
      this.tabs.set(tab.id, tab)
      // Whoever follows the page that opened this one wants to see it.
      if (tab.openerId !== undefined && this.tabs.get(this.lastUsed)?.targetId === tab.openerId) this.lastUsed = tab.id
      // Sent together: a page without a link to its opener has no process to answer the others until it may run.
      // Chromium still carries them out in this order.
      await Promise.all([
        run('Page.enable'),
        run('Page.setLifecycleEventsEnabled', { enabled: true }),
        run('Runtime.enable'),
        run('Log.enable'),
        run('Network.enable'),
        // Background tabs otherwise stop drawing and report themselves as hidden.
        run('Emulation.setFocusEmulationEnabled', { enabled: true }),
        run('Emulation.setDeviceMetricsOverride', { ...this.viewport, deviceScaleFactor: 1, mobile: false }),
        this.followFrames(sessionId),
        run('Runtime.runIfWaitingForDebugger'),
      ])
      waiter.resolve(tab)
      this.changed()
    } catch (error: unknown) {
      waiter.reject(error)
      this.attached.delete(targetInfo.targetId)
      if (this.creating > 0) this.refusedPages.set(targetInfo.targetId, error)
      const tab = this.byTarget(targetInfo.targetId)
      if (tab !== undefined) this.forget(tab)
      // A paused page cannot close and blocks the page that opened it. Let it run only once nothing answers its requests.
      const held = await run('Fetch.enable', { patterns: [{ requestStage: 'Request' }] }).then(() => true, () => false)
      if (held) run('Runtime.runIfWaitingForDebugger').catch(() => {})
      await this.connection.send('Target.closeTarget', { targetId: targetInfo.targetId }).catch(() => {})
    } finally {
      this.preparing.delete(targetInfo.targetId)
    }
  }

  /** Attach to embedded documents with a process of their own. They do not wait: the address proxy judges what they load. */
  private async followFrames(sessionId: string): Promise<void> {
    await this.connection.send('Target.setAutoAttach', {
      autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe' }],
    }, { sessionId })
  }

  /** Chromium reports a frame to the session of the process that embeds it. */
  private frameEvent(tab: Tab, parentSession: string, method: string, params: Record<string, unknown>): void {
    const sessionId = String(params.sessionId)
    if (method === 'Target.attachedToTarget') {
      if (!this.has(tab) || tab.frameSessions.size >= MAX_FRAME_SESSIONS) {
        this.connection.send('Target.detachFromTarget', { sessionId }, { sessionId: parentSession }).catch(() => {})
        return
      }
      const { targetInfo } = params as { targetInfo: { parentFrameId?: string } }
      const stop = this.connection.on(sessionId, (name, details) => { this.frameEvent(tab, sessionId, name, details) })
      tab.frameSessions.set(sessionId, { sessionId, parentFrameId: targetInfo.parentFrameId, stop })
      // The frame can be gone already.
      this.followFrames(sessionId).catch(() => {})
    } else if (method === 'Target.detachedFromTarget') {
      tab.frameSessions.get(sessionId)?.stop()
      tab.frameSessions.delete(sessionId)
    }
  }

  private pageEvent(tab: Tab, method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'Target.attachedToTarget':
      case 'Target.detachedFromTarget':
        this.frameEvent(tab, tab.sessionId, method, params)
        return
      case 'Fetch.requestPaused':
        this.gate(tab, params as PausedRequest)
        return
      case 'Page.frameNavigated': {
        const { frame, type } = params as { frame: { id: string; parentId?: string; url: string; loaderId: string }; type?: string }
        if (frame.parentId !== undefined) return
        this.judgeArrival(tab, frame.url)
        tab.url = frame.url.slice(0, MAX_ENTRY_TEXT)
        tab.generation++
        if (tab.loaderId !== frame.loaderId) {
          tab.loaderId = frame.loaderId
          tab.milestones.clear()
        }
        // A page brought back from memory is complete and reports no milestones.
        if (type === 'BackForwardCacheRestore') for (const milestone of ['DOMContentLoaded', 'load']) tab.milestones.add(milestone)
        break
      }
      case 'Page.navigatedWithinDocument':
        if (params.frameId !== tab.targetId) return
        tab.url = String(params.url).slice(0, MAX_ENTRY_TEXT)
        // The document stays, so a wait for it is over.
        tab.generation++
        break
      case 'Page.lifecycleEvent':
        if (params.frameId !== tab.targetId) return
        if (params.name === 'init' && tab.loaderId !== params.loaderId) {
          tab.loaderId = String(params.loaderId)
          tab.milestones.clear()
        }
        if (params.loaderId === tab.loaderId) tab.milestones.add(String(params.name))
        if (params.name === 'load') this.refreshTitles().catch(() => {})
        break
      case 'Page.frameStartedLoading':
      case 'Page.frameStoppedLoading':
        if (params.frameId !== tab.targetId) return
        tab.loading = method === 'Page.frameStartedLoading'
        break
      case 'Page.javascriptDialogOpening':
        void this.dialog(tab, params as DialogOpening)
        return
      case 'Page.javascriptDialogClosed':
        tab.openDialog?.end()
        return
      case 'Runtime.consoleAPICalled': {
        const { type, args } = params as { type: string; args: { value?: unknown; description?: string }[] }
        this.log(tab, type === 'warning' ? 'warn' : type, args.map(arg => arg.description ?? printable(arg.value)).join(' '))
        return
      }
      case 'Runtime.exceptionThrown': {
        const { exceptionDetails: details } = params as { exceptionDetails: { text: string; exception?: { description?: string } } }
        this.log(tab, 'error', details.exception?.description ?? details.text)
        return
      }
      case 'Log.entryAdded': {
        const { entry } = params as { entry: { level: string; text: string; url?: string } }
        this.log(tab, entry.level === 'warning' ? 'warn' : entry.level, entry.url === undefined ? entry.text : `${entry.text} (${entry.url})`)
        return
      }
      case 'Network.requestWillBeSent': {
        const { requestId, request, type } = params as { requestId: string; request: { method: string; url: string }; type?: string }
        pushBounded(tab.network, {
          requestId, method: request.method, url: request.url.slice(0, MAX_ENTRY_TEXT), type: type ?? 'Other',
        }, this.limits.maxNetworkEntries)
        return
      }
      case 'Network.responseReceived': {
        const { requestId, response, type, frameId } = params as {
          requestId: string
          response: { status: number }
          type: string
          frameId?: string
        }
        const entry = tab.network.findLast(item => item.requestId === requestId)
        if (entry !== undefined) entry.status = response.status
        if (type === 'Document' && frameId === tab.targetId) tab.status = response.status
        return
      }
      case 'Network.loadingFailed': {
        const entry = tab.network.findLast(item => item.requestId === params.requestId)
        const errorText = String(params.errorText)
        if (entry !== undefined) entry.failure = errorText
        if (params.requestId === tab.mainRequest?.id && params.type === 'Document' && tab.refused === undefined && errorText !== 'net::ERR_ABORTED') {
          tab.mainFailed = errorText
          this.changed()
        }
        return
      }
      case 'Page.downloadWillBegin': {
        const name = typeof params.suggestedFilename === 'string' ? params.suggestedFilename.slice(0, MAX_ENTRY_TEXT) : ''
        pushBounded(tab.dialogs, name === '' ? 'Download blocked' : `Download blocked: ${name}`, 20)
        tab.downloadBlocked = name
        this.changed()
        return
      }
      default:
        // Domains report many events nobody here reads.
        return
    }
    this.changed()
  }

  /** Answer a dialog, which blocks its page until then. */
  private async dialog(tab: Tab, { type, message, url, defaultPrompt = '' }: DialogOpening): Promise<void> {
    const settled = Promise.withResolvers<void>()
    let decision: DialogDecision
    if (this.answerer === undefined || (type !== 'confirm' && type !== 'prompt')) {
      // Staying on the page is what a refused dialog means, except when the caller wants to leave it.
      const accept = type === 'beforeunload'
      decision = { accept, outcome: `${accept ? 'accepted' : 'dismissed'} automatically` }
    } else if (tab.dialogQuestions++ >= MAX_DIALOG_QUESTIONS) {
      decision = { accept: false, outcome: `dismissed, because the user was already asked about ${MAX_DIALOG_QUESTIONS} dialogs` }
    } else {
      const origin = URL.canParse(url) ? new URL(url).origin : tab.url
      decision = await this.ask(tab, this.answerer, { type, message, suggested: defaultPrompt, origin }, settled.promise)
    }
    pushBounded(tab.dialogs, `Dialog, ${decision.outcome}: ${`${type}: ${message}`.slice(0, MAX_ENTRY_TEXT)}`, 20)
    // Before the answer, because the page can open its next dialog right after it.
    tab.openDialog = undefined
    settled.resolve()
    const { accept, text } = decision
    await this.send(tab, 'Page.handleJavaScriptDialog', { accept, ...text === undefined ? {} : { promptText: text } }).catch(() => {})
  }

  private async ask(tab: Tab, answerer: DialogAnswerer, dialog: PageDialog, settled: Promise<void>): Promise<DialogDecision> {
    const ended = new AbortController()
    const end = (): void => { ended.abort(new DOMException('the dialog is gone', 'AbortError')) }
    tab.openDialog = { settled, end }
    const release = this.connection.hold(tab.sessionId)
    void this.connection.closed.then(end)
    try {
      const { operation } = this
      return await answerer(dialog, operation === undefined ? ended.signal : AbortSignal.any([ended.signal, operation]))
    } catch (_failed: unknown) {
      return { accept: false, outcome: 'dismissed, because the user could not be asked' }
    } finally {
      release()
    }
  }

  /** Judge every request for a main document, whoever started it: the caller, a link, a script, or a redirect. */
  private gate(tab: Tab, paused: PausedRequest): void {
    const answer = (method: string, params: Record<string, unknown>): void => {
      // The page can leave or close while its request waits.
      this.send(tab, method, { requestId: paused.requestId, ...params }).catch(() => {})
    }
    if (paused.frameId !== tab.targetId) {
      answer('Fetch.continueRequest', {})
      return
    }
    const previous = tab.mainRequest
    const id = paused.networkId ?? paused.requestId
    tab.mainRequest = { id, url: paused.request.url }
    const redirect = previous !== undefined && previous.id === id
    const refusal = this.judge(paused.request.url, this.startedByPublicPage(tab, paused.request.url, redirect ? previous.url : undefined))
    if (refusal === undefined) {
      tab.admittedUrl = withoutFragment(paused.request.url)
      answer('Fetch.continueRequest', {})
      return
    }
    tab.refused = { ...refusal, url: paused.request.url.slice(0, MAX_ENTRY_TEXT) }
    // Any other reason replaces the current page with an error page.
    answer('Fetch.failRequest', { errorReason: 'Aborted' })
    this.changed()
  }

  /** Judge a page that arrived without a request, as one from Chromium's prefetch memory does. */
  private judgeArrival(tab: Tab, address: string): void {
    const admitted = tab.admittedUrl === withoutFragment(address)
    tab.admittedUrl = undefined
    if (admitted || !/^https?:/u.test(address)) return
    const refusal = this.judge(address, this.startedByPublicPage(tab, address, undefined))
    if (refusal === undefined) return
    tab.refused = { ...refusal, url: address.slice(0, MAX_ENTRY_TEXT) }
    this.send(tab, 'Page.navigate', { url: 'about:blank' }).catch(() => {})
  }

  private judge(address: string, fromPublicPage: boolean): Refusal | undefined {
    try {
      return this.policy.admitNavigation(parseSiteUrl(address), fromPublicPage)
    } catch (error: unknown) {
      if (error instanceof BrowserError) return { code: error.code, message: error.message }
      throw error
    }
  }

  private startedByPublicPage(tab: Tab, destination: string, redirectedFrom: string | undefined): boolean {
    if (redirectedFrom !== undefined) return !isLocalPage(redirectedFrom)
    if (tab.callerUrl === withoutFragment(destination)) return false
    if (tab.url !== 'about:blank') return !isLocalPage(tab.url)
    const opener = tab.openerId === undefined ? undefined : this.byTarget(tab.openerId)
    return opener === undefined || !isLocalPage(opener.url)
  }

  private log(tab: Tab, level: string, text: string): void {
    pushBounded(tab.console, { level, text: text.slice(0, MAX_ENTRY_TEXT), at: Date.now() }, this.limits.maxConsoleEntries)
  }
}

/** Session of an embedded document with a process of its own. */
interface FrameSession {
  readonly sessionId: string
  readonly parentFrameId: string | undefined
  readonly stop: () => void
}

/** The site an address belongs to, also when a page made the address itself. */
function siteUrl(address: string): URL | undefined {
  const text = address.replace(/^blob:/u, '')
  return /^https?:/u.test(text) && URL.canParse(text) ? new URL(text) : undefined
}

type DialogOpening = { type: string; message: string; url: string; defaultPrompt?: string }

type PausedRequest = {
  requestId: string
  networkId?: string
  frameId: string
  request: { url: string }
}

/** Requests carry no fragment. */
function withoutFragment(address: string): string {
  return address.replace(/#.*$/su, '')
}

function isLocalPage(address: string): boolean {
  return URL.canParse(address) && isLoopbackHost(new URL(address).hostname.replace(/^\[|\]$/gu, ''))
}

function pushBounded<T>(list: T[], value: T, limit: number): void {
  list.push(value)
  if (list.length > limit) list.splice(0, list.length - limit)
}

function printable(value: unknown): string {
  if (value === undefined) return 'undefined'
  return typeof value === 'string' ? value : JSON.stringify(value)
}
