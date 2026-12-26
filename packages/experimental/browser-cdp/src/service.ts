/** What a user interface does with the built-in browser. @module */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ResolvedConfig } from './config.ts'
import { BrowserError } from './error.ts'
import type { BrowserSessions, AgentBrowser } from './sessions.ts'
import type { Tab, Viewport } from './tabs.ts'
import type { BrowserView } from './types.ts'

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
  constructor(private readonly sessions: BrowserSessions, private readonly config: ResolvedConfig) {}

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

  private tab(sessionId: SessionId, tabId: string): { browser: AgentBrowser; tab: Tab } {
    const browser = this.sessions.peek(sessionId)
    if (browser === undefined) throw new BrowserError('The browser is not running.', 'TAB_GONE')
    return { browser, tab: browser.tabs.get(tabId) }
  }
}
