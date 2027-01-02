/** What a user interface does with the built-in browser. @module */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ResolvedConfig } from './config.ts'
import { BrowserError } from './error.ts'
import { parseSiteUrl } from './policy.ts'
import type { BrowserSessions, AgentBrowser } from './sessions.ts'
import type { Tab, Viewport } from './tabs.ts'
import type { BrowserElementView, BrowserStatus, BrowserView, EndpointTestResult } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Browser of each Session, as a person watches and uses it; present while the built-in browser is on. */
    browserCdp: BuiltInBrowser
  }
}

/**
 * The same browsers the agent's tools operate, for a person. Operations on a running browser do not wait for the
 * agent's current call. The site policy applies to both.
 */
export class BuiltInBrowser {
  /**
   * @param sessions - browsers and site policies.
   * @param config - resolved plugin configuration.
   */
  constructor(
    private readonly sessions: BrowserSessions,
    private readonly config: ResolvedConfig,
    private readonly onRefresh?: () => Promise<void>,
  ) {}

  /**
   * Describe the browser of a Session.
   * @param sessionId - Session, live or not.
   * @returns its tabs, or none when no browser runs.
   */
  view(sessionId: SessionId): BrowserView {
    return this.sessions.view(sessionId)
  }

  /**
   * Observe the browser of a Session, also before it starts.
   * @param sessionId - Session to observe.
   * @param listener - called after each change.
   * @returns the disposer.
   */
  watch(sessionId: SessionId, listener: () => void): () => void {
    return this.sessions.watch(sessionId, listener)
  }

  /**
   * Open an empty tab, and start the browser when none runs.
   * @param agent - live Agent that owns the browser.
   * @param signal - cancellation.
   * @returns the new tab's id.
   */
  async open(agent: Agent, signal: AbortSignal): Promise<string> {
    const create = async ({ tabs }: AgentBrowser): Promise<string> => {
      const tab = await tabs.create(signal)
      tabs.use(tab)
      return tab.id
    }
    const running = this.sessions.peek(agent.id)
    return running === undefined ? await this.sessions.run(agent, signal, create) : await create(running)
  }

  /**
   * Validate and approve an address, then open it in a new tab (closing the tab if navigation fails).
   * @param agent - live Agent that owns the browser.
   * @param url - absolute HTTP(S) address.
   * @param signal - cancellation.
   * @returns the new tab's id.
   */
  async openUrl(agent: Agent, url: string, signal: AbortSignal): Promise<string> {
    parseSiteUrl(url)
    await this.sessions.requestAccess(agent, url, { byUser: true }, signal)
    const tabId = await this.open(agent, signal)
    try {
      const { browser: { tabs }, tab } = this.tab(agent.id, tabId)
      await tabs.navigate(tab, url, 'commit', this.config.navigationTimeoutMs, signal)
      return tabId
    } catch (error: unknown) {
      await this.close(agent.id, tabId).catch(() => {})
      throw error
    }
  }

  /**
   * Stop the running browser of a Session without closing the Session.
   * @param sessionId - Session that owns the browser.
   */
  async stop(sessionId: SessionId): Promise<void> {
    await this.sessions.stop(sessionId)
  }

  /**
   * Report whether a browser is available and which mode/target is active.
   * When `refresh` is true, also updates whether the agent gets the browser tools.
   * @param refresh - re-run availability detection and tool registration.
   * @returns current browser status.
   */
  async status(refresh: boolean = false): Promise<BrowserStatus> {
    if (refresh && this.onRefresh !== undefined) await this.onRefresh()
    return await this.sessions.checkStatus()
  }

  /**
   * Probe a local debugging endpoint without creating a browser context or tabs.
   * @param endpoint - candidate debugging address.
   * @param signal - cancellation.
   * @returns test result.
   */
  testEndpoint(endpoint: string, signal: AbortSignal): Promise<EndpointTestResult> {
    return this.sessions.testEndpoint(endpoint, signal)
  }

  /**
   * Open an address. A site the agent may not use yet is asked about first, because the agent sees every page in its browser.
   * @param agent - live Agent that owns the browser.
   * @param tabId - open tab.
   * @param url - absolute HTTP(S) address.
   * @param signal - cancellation.
   * @throws {BrowserError} the refusal, or `NAVIGATION_FAILED`.
   */
  async navigate(agent: Agent, tabId: string, url: string, signal: AbortSignal): Promise<void> {
    this.tab(agent.id, tabId)
    await this.sessions.requestAccess(agent, url, { byUser: true }, signal)
    const { browser: { tabs }, tab } = this.tab(agent.id, tabId)
    await tabs.navigate(tab, url, 'commit', this.config.navigationTimeoutMs, signal)
  }

  /**
   * Move through a tab's history or load its page again.
   * @param sessionId - Session that owns the browser.
   * @param tabId - open tab.
   * @param action - direction.
   * @param signal - cancellation.
   */
  async history(sessionId: SessionId, tabId: string, action: 'back' | 'forward' | 'reload', signal: AbortSignal): Promise<void> {
    const { browser: { tabs }, tab } = this.tab(sessionId, tabId)
    await tabs.history(tab, action, 'commit', this.config.navigationTimeoutMs, signal)
  }

  /**
   * Close a tab.
   * @param sessionId - Session that owns the browser.
   * @param tabId - open tab.
   */
  async close(sessionId: SessionId, tabId: string): Promise<void> {
    await this.tab(sessionId, tabId).browser.tabs.close(tabId)
  }

  /**
   * Change the page area of a tab.
   * @param sessionId - Session that owns the browser.
   * @param tabId - open tab.
   * @param size - wanted size in CSS pixels; it is limited like the agent's own.
   * @param signal - cancellation.
   */
  async resize(sessionId: SessionId, tabId: string, size: Viewport, signal: AbortSignal): Promise<void> {
    const { browser: { page }, tab } = this.tab(sessionId, tabId)
    await page.resize(tab, size, signal)
  }

  /**
   * Describe the element a person points at. The page is only read.
   * @param sessionId - Session that owns the browser.
   * @param tabId - open tab.
   * @param at - position in CSS pixels of the page area, or null for the element that has the keyboard focus.
   * @param signal - cancellation.
   * @returns the element, or null when there is none or the page is changing.
   */
  async describeElement(
    sessionId: SessionId, tabId: string, at: { readonly x: number; readonly y: number } | null, signal: AbortSignal,
  ): Promise<BrowserElementView | null> {
    const { browser: { page }, tab } = this.tab(sessionId, tabId)
    return await page.elementAt(tab, at, signal) ?? null
  }

  private tab(sessionId: SessionId, tabId: string): { browser: AgentBrowser; tab: Tab } {
    const browser = this.sessions.peek(sessionId)
    if (browser === undefined) throw new BrowserError('The browser is not running.', 'TAB_GONE')
    return { browser, tab: browser.tabs.get(tabId) }
  }
}
