/**
 * Keyless search over DuckDuckGo's HTML results page.
 * @module @deepseek-ai/dsh-web-search-keyless/duckduckgo
 */

import { WebError } from '@deepseek-ai/dsh-web'
import type { WebSearchSource } from '@deepseek-ai/dsh-web'
import { PacedSearchProvider, SearchRefusedError, USER_AGENT, retryAfterMs } from './paced.ts'
import type { Pace } from './paced.ts'

/** Registration id; the value of the web service's `searchProvider` that selects this provider. */
export const DUCKDUCKGO_PROVIDER_ID = 'duckduckgo'

const ENDPOINT = 'https://html.duckduckgo.com/html/'

/** Wire values of the `kp` parameter. */
const SAFE_SEARCH = { strict: '1', moderate: '-1', off: '-2' } as const

/** How strictly DuckDuckGo filters adult content. */
export type SafeSearch = keyof typeof SAFE_SEARCH

/** Options of every DuckDuckGo search. */
export interface DuckDuckGoOptions extends Pace {
  /** DuckDuckGo region code such as `us-en`; empty sends none. */
  readonly region: string
  /** Adult-content filter. */
  readonly safeSearch: SafeSearch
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

/** Searches DuckDuckGo alone. */
export class DuckDuckGoSearchProvider extends PacedSearchProvider {
  readonly id = DUCKDUCKGO_PROVIDER_ID
  readonly title = 'DuckDuckGo'
  readonly description = {
    en: 'Free, with no account or key. Search queries are sent to DuckDuckGo, which can refuse frequent searches.',
    zh: '免费，无需账号或密钥。搜索词会发送给 DuckDuckGo；搜索过于频繁时可能被拒绝。',
    ja: '無料で、アカウントやキーは不要です。検索語は DuckDuckGo に送信され、頻繁に検索すると拒否されることがあります。',
    es: 'Gratis, sin cuenta ni clave. Las búsquedas se envían a DuckDuckGo, que puede rechazarlas si son muy frecuentes.',
    fr: 'Gratuit, sans compte ni clé. Les recherches sont envoyées à DuckDuckGo, qui peut les refuser si elles sont trop fréquentes.',
    de: 'Kostenlos, ohne Konto oder Schlüssel. Suchanfragen werden an DuckDuckGo gesendet, das häufige Suchen ablehnen kann.',
    ru: 'Бесплатно, без аккаунта и ключа. Запросы отправляются в DuckDuckGo, который может отклонять слишком частые запросы.',
    pt: 'Gratuito, sem conta nem chave. As pesquisas são enviadas ao DuckDuckGo, que pode recusar pesquisas frequentes.',
  }

  /**
   * @param options - options of every search.
   * @param onRefused - told when DuckDuckGo refuses and how long it is then left alone.
   */
  constructor(private readonly options: DuckDuckGoOptions, onRefused?: (title: string, waitMs: number) => void) {
    super(options, onRefused)
  }

  protected async request(query: string, signal: AbortSignal): Promise<WebSearchSource[]> {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      redirect: 'error',
      headers: { 'accept': 'text/html', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': USER_AGENT },
      body: new URLSearchParams({
        q: query,
        kp: SAFE_SEARCH[this.options.safeSearch],
        ...this.options.region === '' ? {} : { kl: this.options.region },
      }).toString(),
      signal,
    })
    const page = await response.text()
    // The challenge page arrives with status 202. Its form id identifies it; result text can contain the word itself.
    if (response.status === 202 || response.status === 429 || page.includes('id="challenge-form"')) {
      throw new SearchRefusedError('DuckDuckGo refused the search as automated traffic', retryAfterMs(response))
    }
    if (response.status !== 200) throw new WebError(`DuckDuckGo answered HTTP ${String(response.status)}`, 'WEB_PROVIDER_ERROR')
    const sources = parseResults(page)
    if (sources === undefined) throw new WebError('DuckDuckGo returned a page without readable results; its format may have changed', 'WEB_PROVIDER_ERROR')
    return sources
  }
}
