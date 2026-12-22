/**
 * Request pacing, refusals, and failure reporting shared by the keyless providers.
 * @module @deepseek-ai/dsh-web-search-keyless/paced
 */

import { setTimeout as delay } from 'node:timers/promises'
import { WebError } from '@deepseek-ai/dsh-web'
import type { WebSearchProvider, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'

/** An honest product agent; DuckDuckGo refuses requests that pose as a browser. */
export const USER_AGENT = 'agent-client/1.0'

/** Thrown by a provider's request when the service turns this client away, as opposed to failing. */
export class SearchRefusedError extends WebError {
  /**
   * @param message - what the service answered.
   * @param retryAfterMs - how long the service asks to be left alone, when it says so.
   */
  constructor(message: string, readonly retryAfterMs?: number) {
    super(message, 'WEB_PROVIDER_ERROR')
  }
}

/** Timing of the requests to one service, in milliseconds. */
export interface Pace {
  /** Limit on one request. */
  readonly timeoutMs: number
  /** Shortest time between the starts of two requests. */
  readonly minIntervalMs: number
  /** How long to leave the service alone after a refusal that names no time. */
  readonly cooldownMs: number
}

/**
 * Read a `Retry-After` header.
 * @param response - the refusing response.
 * @returns the wait in milliseconds; undefined when the header is absent or not a number of seconds.
 */
export function retryAfterMs(response: Response): number | undefined {
  const seconds = Number(response.headers.get('retry-after') ?? Number.NaN)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined
}

/** A provider whose service limits anonymous clients. */
export abstract class PacedSearchProvider implements WebSearchProvider {
  abstract readonly id: string
  abstract readonly title: string
  abstract readonly description: NonNullable<WebSearchProvider['description']>
  private nextStart = 0
  private waiting = 0
  private refusedUntil = 0

  /**
   * @param pace - request timing.
   * @param onRefused - told when the service refuses and how long it is then left alone.
   */
  constructor(protected readonly pace: Pace, private readonly onRefused: (title: string, waitMs: number) => void = () => {}) {}

  /**
   * Send one search to the service.
   * @param query - the search query.
   * @param signal - fires on cancellation and on timeout.
   * @returns the sources in rank order.
   * @throws {@link SearchRefusedError} when the service turns this client away; {@link WebError} on other failures.
   */
  protected abstract request(query: string, signal: AbortSignal): Promise<WebSearchSource[]>

  available(): boolean {
    return true
  }

  /**
   * Search once the service's turn comes up.
   * @param request - the search; the web service applies its `maxResults`.
   * @param signal - cancels the wait and the request.
   * @param maxWaitMs - fail instead of waiting longer than this for a turn.
   * @returns the sources found.
   */
  async search(request: WebSearchRequest, signal?: AbortSignal, maxWaitMs = Number.POSITIVE_INFINITY): Promise<WebSearchResult> {
    let timeout: AbortSignal | undefined
    try {
      await this.waitForTurn(signal, maxWaitMs)
      timeout = AbortSignal.timeout(this.pace.timeoutMs)
      const sources = await this.request(request.query, signal === undefined ? timeout : AbortSignal.any([signal, timeout]))
      return { sources, truncated: false }
    } catch (error) {
      if (signal?.aborted === true) throw new WebError(`${this.title} search aborted`, 'WEB_ABORTED', { cause: signal.reason })
      if (error instanceof SearchRefusedError) {
        const wait = error.retryAfterMs ?? this.pace.cooldownMs
        this.refusedUntil = Date.now() + wait
        this.onRefused(this.title, wait)
      }
      if (error instanceof WebError) throw error
      if (timeout?.aborted === true) throw new WebError(`${this.title} did not answer within ${String(this.pace.timeoutMs)} ms`, 'WEB_PROVIDER_ERROR', { cause: error })
      throw new WebError(`${this.title} request failed: ${error instanceof Error ? error.message : String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
    }
  }

  /** Space out requests: `web_search` sends its queries together, and these services refuse bursts. */
  private async waitForTurn(signal: AbortSignal | undefined, maxWaitMs: number): Promise<void> {
    signal?.throwIfAborted()
    this.assertNotRefused()
    if (this.nextStart - Date.now() + this.waiting * this.pace.minIntervalMs > maxWaitMs) {
      throw new WebError(`${this.title} has too many searches waiting`, 'WEB_PROVIDER_ERROR')
    }
    this.waiting++
    try {
      // Recheck after every delay: an earlier waiter may have taken the turn.
      for (let wait = this.nextStart - Date.now(); wait > 0; wait = this.nextStart - Date.now()) {
        await delay(wait, undefined, signal === undefined ? {} : { signal })
        this.assertNotRefused()
      }
    } finally {
      this.waiting--
    }
    this.nextStart = Date.now() + this.pace.minIntervalMs
  }

  /** Asking again during a refusal can prolong it. */
  private assertNotRefused(): void {
    const left = this.refusedUntil - Date.now()
    if (left > 0) throw new WebError(`${this.title} refused a recent search and is not asked again for ${String(Math.ceil(left / 1000))} s`, 'WEB_PROVIDER_ERROR')
  }
}
