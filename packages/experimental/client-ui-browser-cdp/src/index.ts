/**
 * Host half of the built-in browser's panel: the `browserUi` Remote that streams a Session's tabs and operates them.
 * Pictures and input use the browser's own socket.
 * @module @deepseek-ai/dsh-client-ui-browser-cdp
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { BrowserError, BrowserSessionError } from '@deepseek-ai/dsh-browser-cdp'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { BrowserElementView, BrowserStatus, BrowserView, EndpointTestResult } from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Remote that serves the browser panel; present while the built-in browser is on. */
    browserUi: BrowserUiController
  }
}

async function calling<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof BrowserError || error instanceof BrowserSessionError) {
      throw new RemoteError('browserUi/failed', error.message, { reason: error.code }, { cause: error })
    }
    throw error
  }
}

/** Serves the browser panel. Every operation follows the site policy of the Session's browser. */
export class BrowserUiController extends TypertRemoteService {
  static inject = ['browserCdp']

  private readonly home: Context
  private readonly lifetime = new AbortController()

  constructor(ctx: Context) {
    super(ctx, 'browserUi')
    this.home = ctx
    ctx.effect(() => () => { this.lifetime.abort() }, 'browser-ui: end streams')
  }

  /**
   * Stream the browser of a Session: its state now, then after each change. States may be skipped when the reader is slow.
   * It neither loads the Session nor starts a browser.
   * @param sessionId - Session to follow.
   * @param signal - ends the stream.
   * @returns the states.
   */
  @Remote({ mode: 'stream' })
  async *follow(sessionId: SessionId, signal: AbortSignal): AsyncIterable<BrowserView> {
    const ended = AbortSignal.any([signal, this.lifetime.signal])
    let changed = Promise.withResolvers<void>()
    const wake = (): void => { changed.resolve() }
    const off = this.home.browserCdp.watch(sessionId, wake)
    ended.addEventListener('abort', wake, { once: true })
    try {
      while (!ended.aborted) {
        changed = Promise.withResolvers<void>()
        yield this.home.browserCdp.view(sessionId)
        await changed.promise
      }
    } finally {
      off()
      ended.removeEventListener('abort', wake)
    }
  }

  /**
   * Open an empty tab, and start the browser when none runs.
   * @param agent - Agent that owns the browser.
   * @param signal - request cancellation.
   * @returns the new tab's id.
   * @throws `browserUi/failed` when no browser starts or too many tabs are open.
   */
  @Remote
  async open(agent: Agent, signal: AbortSignal): Promise<string> {
    return await calling(() => this.home.browserCdp.open(agent, signal))
  }

  /**
   * Validate and approve an address, then open it in a new tab (closing the tab if navigation fails).
   * @param agent - Agent that owns the browser.
   * @param url - absolute HTTP(S) address.
   * @param signal - request cancellation.
   * @returns the new tab's id.
   * @throws `browserUi/failed` when the site is refused, no browser starts, or navigation fails.
   */
  @Remote
  async openUrl(agent: Agent, url: string, signal: AbortSignal): Promise<string> {
    return await calling(() => this.home.browserCdp.openUrl(agent, url, signal))
  }

  /**
   * Stop the running browser of a Session without closing the Session itself.
   * @param sessionId - Session that owns the browser.
   */
  @Remote
  async stop(sessionId: SessionId): Promise<void> {
    await calling(() => this.home.browserCdp.stop(sessionId))
  }

  /**
   * Report whether a browser is installed or configured, and optionally re-run tool registration.
   * @param refresh - re-evaluate browser availability and mount/unmount tools.
   * @returns current browser status.
   */
  @Remote
  async status(refresh?: boolean): Promise<BrowserStatus> {
    return await calling(() => this.home.browserCdp.status(refresh === true))
  }

  /**
   * Probe a local debugging endpoint without creating a browser context or tabs.
   * @param endpoint - debugging address to test.
   * @param signal - request cancellation.
   * @returns test result with the reported browser product or an actionable error message.
   */
  @Remote
  async testEndpoint(endpoint: string, signal: AbortSignal): Promise<EndpointTestResult> {
    return await calling(() => this.home.browserCdp.testEndpoint(endpoint, signal))
  }

  /**
   * Open an address in a tab. A site the agent may not use yet is asked about on the Session's approval card first.
   * @param agent - Agent that owns the browser.
   * @param tabId - open tab.
   * @param url - absolute HTTP(S) address.
   * @param signal - request cancellation.
   * @throws `browserUi/failed` when the site is refused or does not load.
   */
  @Remote
  async navigate(agent: Agent, tabId: string, url: string, signal: AbortSignal): Promise<void> {
    await calling(() => this.home.browserCdp.navigate(agent, tabId, url, signal))
  }

  /**
   * Go back or forward in a tab, or load its page again.
   * @param sessionId - Session that owns the browser.
   * @param tabId - open tab.
   * @param action - direction.
   * @param signal - request cancellation.
   * @throws `browserUi/failed` when there is no such page.
   */
  @Remote
  async history(sessionId: SessionId, tabId: string, action: 'back' | 'forward' | 'reload', signal: AbortSignal): Promise<void> {
    await calling(() => this.home.browserCdp.history(sessionId, tabId, action, signal))
  }

  /**
   * Close a tab.
   * @param sessionId - Session that owns the browser.
   * @param tabId - open tab.
   * @throws `browserUi/failed` when it is not open.
   */
  @Remote
  async closeTab(sessionId: SessionId, tabId: string): Promise<void> {
    await calling(() => this.home.browserCdp.close(sessionId, tabId))
  }

  /**
   * Change the page area of a tab.
   * @param sessionId - Session that owns the browser.
   * @param tabId - open tab.
   * @param width - wanted width in CSS pixels; both are limited like the agent's own.
   * @param height - wanted height in CSS pixels.
   * @param signal - request cancellation.
   * @throws `browserUi/failed` when the tab is not open.
   */
  @Remote
  async resize(sessionId: SessionId, tabId: string, width: number, height: number, signal: AbortSignal): Promise<void> {
    await calling(() => this.home.browserCdp.resize(sessionId, tabId, { width, height }, signal))
  }

  /**
   * Describe the element the user points at, without changing the page.
   * @param sessionId - Session that owns the browser.
   * @param tabId - open tab.
   * @param at - position in CSS pixels of the page area, or null for the focused element.
   * @param signal - request cancellation.
   * @returns the element, or null when there is none.
   * @throws `browserUi/failed` when the tab is not open.
   */
  @Remote
  async describeElement(
    sessionId: SessionId, tabId: string, at: { x: number; y: number } | null, signal: AbortSignal,
  ): Promise<BrowserElementView | null> {
    return await calling(() => this.home.browserCdp.describeElement(sessionId, tabId, at, signal))
  }
}

export default BrowserUiController
