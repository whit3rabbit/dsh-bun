/**
 * Keyless search over DuckDuckGo's HTML results page.
 * @module @deepseek-ai/dsh-web-search-duckduckgo/provider
 */

import { setTimeout as delay } from 'node:timers/promises'
import { WebError } from '@deepseek-ai/dsh-web'
import type { WebSearchProvider, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'

/** Registration id; the value of the web service's `searchProvider` that selects this provider. */
export const DUCKDUCKGO_PROVIDER_ID = 'duckduckgo'

const ENDPOINT = 'https://html.duckduckgo.com/html/'

/** An honest product agent. DuckDuckGo answers browser agents sent without a browser's other traits with a challenge page. */
const USER_AGENT = 'agent-client/1.0'

/** Wire values of the `kp` parameter. */
const SAFE_SEARCH = { strict: '1', moderate: '-1', off: '-2' } as const

/** How strictly DuckDuckGo filters adult content. */
export type SafeSearch = keyof typeof SAFE_SEARCH

/** Options of every search. */
export interface DuckDuckGoOptions {
  /** DuckDuckGo region code such as `us-en`; empty sends none. */
  readonly region: string
  /** Adult-content filter. */
  readonly safeSearch: SafeSearch
  /** Limit on one request, in milliseconds. */
  readonly timeoutMs: number
  /** Shortest time between the starts of two requests, in milliseconds. */
  readonly minIntervalMs: number
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' }

/** Decode in one pass, so an escaped escape such as `&amp;lt;` is decoded once. */
function decodeEntities(text: string): string {
  return text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]+));/giu, (match, hex?: string, decimal?: string, name?: string) => {
    if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? match
    const code = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16)
    return code > 0 && code <= 0x10_FF_FF ? String.fromCodePoint(code) : match
  })
}

/** Text of an HTML fragment on one line. */
function plainText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/gu, '')).replace(/\s+/gu, ' ').trim()
}

/** Attributes and content of the first link carrying `className` in one result. */
function linkOf(result: string, className: string): { attributes: string; content: string } | undefined {
  for (const [, attributes = '', content = ''] of result.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gu)) {
    if (/\bclass="([^"]*)"/u.exec(attributes)?.[1]?.split(/\s+/u).includes(className) === true) return { attributes, content }
  }
  return undefined
}

/** Target of a result link, unwrapping DuckDuckGo's `/l/?uddg=` redirect; undefined for its own pages and unusable values. */
function targetUrl(href: string): string | undefined {
  const url = URL.parse(decodeEntities(href), ENDPOINT)
  if (url === null) return undefined
  if (!/(?:^|\.)duckduckgo\.com$/u.test(url.hostname)) return /^https?:$/u.test(url.protocol) ? url.href : undefined
  const wrapped = url.pathname === '/l/' ? URL.parse(url.searchParams.get('uddg') ?? '') : null
  return wrapped !== null && /^https?:$/u.test(wrapped.protocol) ? wrapped.href : undefined
}

/**
 * Read the web results of a DuckDuckGo HTML page, leaving out ads.
 * @param page - response body.
 * @returns the sources in page order, without duplicates; undefined when the page is not a results page.
 */
export function parseResults(page: string): WebSearchSource[] | undefined {
  const starts = [...page.matchAll(/<div class="([^"]*)"/gu)].filter(match => match[1]?.split(/\s+/u).includes('result') === true)
  const sources = new Map<string, WebSearchSource>()
  for (const [index, start] of starts.entries()) {
    // Ads are `result--ad` blocks whose links go through DuckDuckGo's click tracker.
    if (start[1]?.split(/\s+/u).includes('web-result') !== true) continue
    const result = page.slice(start.index, starts[index + 1]?.index)
    const link = linkOf(result, 'result__a')
    const url = targetUrl(/\bhref="([^"]*)"/u.exec(link?.attributes ?? '')?.[1] ?? '')
    if (link === undefined || url === undefined || sources.has(url)) continue
    const title = plainText(link.content)
    const snippet = plainText(linkOf(result, 'result__snippet')?.content ?? '')
    sources.set(url, { url, ...title === '' ? {} : { title }, ...snippet === '' ? {} : { snippet } })
  }
  return sources.size > 0 || /class=["']no-results["']/u.test(page) ? [...sources.values()] : undefined
}

/** Search provider that needs no account or key. */
export class DuckDuckGoSearchProvider implements WebSearchProvider {
  readonly id = DUCKDUCKGO_PROVIDER_ID
  readonly title = 'DuckDuckGo'
  readonly description: NonNullable<WebSearchProvider['description']> = {
    en: 'Free, with no account or key. Search queries are sent to DuckDuckGo, which can refuse frequent searches.',
    zh: '免费，无需账号或密钥。搜索词会发送给 DuckDuckGo；搜索过于频繁时可能被拒绝。',
    ja: '無料で、アカウントやキーは不要です。検索語は DuckDuckGo に送信され、頻繁に検索すると拒否されることがあります。',
    es: 'Gratis, sin cuenta ni clave. Las búsquedas se envían a DuckDuckGo, que puede rechazarlas si son muy frecuentes.',
    fr: 'Gratuit, sans compte ni clé. Les recherches sont envoyées à DuckDuckGo, qui peut les refuser si elles sont trop fréquentes.',
    de: 'Kostenlos, ohne Konto oder Schlüssel. Suchanfragen werden an DuckDuckGo gesendet, das häufige Suchen ablehnen kann.',
    ru: 'Бесплатно, без аккаунта и ключа. Запросы отправляются в DuckDuckGo, который может отклонять слишком частые запросы.',
    pt: 'Gratuito, sem conta nem chave. As pesquisas são enviadas ao DuckDuckGo, que pode recusar pesquisas frequentes.',
  }

  private nextStart = 0

  /** @param options - options of every search. */
  constructor(private readonly options: DuckDuckGoOptions) {}

  available(): boolean {
    return true
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    let timeout: AbortSignal | undefined
    let status: number
    let page: string
    try {
      await this.waitForTurn(signal)
      timeout = AbortSignal.timeout(this.options.timeoutMs)
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        redirect: 'error',
        headers: { 'accept': 'text/html', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': USER_AGENT },
        body: new URLSearchParams({
          q: request.query,
          kp: SAFE_SEARCH[this.options.safeSearch],
          ...this.options.region === '' ? {} : { kl: this.options.region },
        }).toString(),
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      })
      status = response.status
      page = await response.text()
    } catch (error) {
      if (signal?.aborted === true) throw new WebError('DuckDuckGo search aborted', 'WEB_ABORTED', { cause: signal.reason })
      if (timeout?.aborted === true) throw new WebError(`DuckDuckGo did not answer within ${String(this.options.timeoutMs)} ms`, 'WEB_PROVIDER_ERROR', { cause: error })
      throw new WebError(`DuckDuckGo request failed: ${error instanceof Error ? error.message : String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
    }
    // The challenge page arrives with status 202. Its form id identifies it; result text can contain the word itself.
    if (status === 202 || page.includes('id="challenge-form"')) {
      throw new WebError('DuckDuckGo refused the search as automated traffic; wait before searching again, or select another search provider', 'WEB_PROVIDER_ERROR')
    }
    if (status !== 200) throw new WebError(`DuckDuckGo answered HTTP ${String(status)}`, 'WEB_PROVIDER_ERROR')
    const sources = parseResults(page)
    if (sources === undefined) throw new WebError('DuckDuckGo returned a page without readable results; its format may have changed', 'WEB_PROVIDER_ERROR')
    // The web service applies `maxResults` and reports the truncation.
    return { sources, truncated: false }
  }

  /**
   * Space out requests. `web_search` sends its queries together, and DuckDuckGo refuses bursts.
   * Every waiter rechecks after its delay, because an earlier one may have taken the turn.
   */
  private async waitForTurn(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    for (let wait = this.nextStart - Date.now(); wait > 0; wait = this.nextStart - Date.now()) {
      await delay(wait, undefined, signal === undefined ? {} : { signal })
    }
    this.nextStart = Date.now() + this.options.minIntervalMs
  }
}
