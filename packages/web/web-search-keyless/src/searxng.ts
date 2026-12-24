/**
 * Search through a SearXNG server that the user names.
 * @module @deepseek-ai/dsh-web-search-keyless/searxng
 */

import { WebError } from '@deepseek-ai/dsh-web'
import type { WebSearchProvider, WebSearchSource } from '@deepseek-ai/dsh-web'
import { PacedSearchProvider, SearchRefusedError, USER_AGENT, retryAfterMs } from './paced.ts'
import type { Pace } from './paced.ts'
import { field, sourcesOf, textField, toSource } from './services.ts'

/**
 * Find the search address of a SearXNG server.
 * @param baseURL - address of the server's start page, with its path when it has one.
 * @returns the address that takes searches.
 * @throws {@link WebError} `WEB_INVALID_URL` when the address is not a plain HTTP(S) one.
 */
export function searchEndpoint(baseURL: string): URL {
  const url = URL.parse(baseURL)
  if (url === null || !/^https?:$/u.test(url.protocol)) throw new WebError('web-search-keyless: searxngBaseURL must be an http or https address', 'WEB_INVALID_URL')
  // `fetch` rejects these on every search; report them at startup instead, without repeating the password.
  if (url.username !== '' || url.password !== '') throw new WebError('web-search-keyless: searxngBaseURL must not contain a user name or password', 'WEB_INVALID_URL')
  return new URL('search', `${url.origin}${url.pathname.replace(/\/*$/u, '/')}`)
}

/** Names of the engines behind a SearXNG server that did not answer, with their reasons. */
function silentEngines(answer: unknown): string {
  const engines = field(answer, 'unresponsive_engines')
  return Array.isArray(engines) ? engines.map(engine => [engine].flat().join(': ')).join(', ').slice(0, 300) : ''
}

/** Searches one SearXNG server, and never another service when it fails. */
export class SearxngSearchProvider extends PacedSearchProvider {
  readonly id = 'searxng'
  readonly title = 'SearXNG'
  readonly description: NonNullable<WebSearchProvider['description']>
  private readonly endpoint: URL

  /**
   * @param baseURL - address of the server's start page.
   * @param pace - request timing.
   * @param onRefused - told when the server refuses and how long it is then left alone.
   */
  constructor(baseURL: string, pace: Pace, onRefused?: (title: string, waitMs: number) => void) {
    super(pace, onRefused)
    this.endpoint = searchEndpoint(baseURL)
    const { host } = this.endpoint
    this.description = {
      en: `Uses the SearXNG server you configured. Search queries are sent to ${host}, which asks the search engines set up there.`,
      zh: `使用你配置的 SearXNG 服务器。搜索词会发送给 ${host}，由它询问在那里设置的搜索引擎。`,
      ja: `設定した SearXNG サーバーを使用します。検索語は ${host} に送信され、そこで設定された検索エンジンに問い合わせます。`,
      es: `Usa el servidor SearXNG que configuraste. Las búsquedas se envían a ${host}, que consulta los buscadores configurados allí.`,
      fr: `Utilise le serveur SearXNG que vous avez configuré. Les recherches sont envoyées à ${host}, qui interroge les moteurs qui y sont configurés.`,
      de: `Verwendet den von Ihnen konfigurierten SearXNG-Server. Suchanfragen werden an ${host} gesendet, der die dort eingerichteten Suchmaschinen fragt.`,
      ru: `Использует настроенный вами сервер SearXNG. Запросы отправляются на ${host}, который обращается к настроенным там поисковым системам.`,
      pt: `Usa o servidor SearXNG que você configurou. As pesquisas são enviadas para ${host}, que consulta os buscadores configurados lá.`,
    }
  }

  protected async request(query: string, signal: AbortSignal): Promise<WebSearchSource[]> {
    // POST keeps the query out of addresses, which servers and proxies log.
    const response = await fetch(this.endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: { 'accept': 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': USER_AGENT },
      body: new URLSearchParams({ q: query, format: 'json' }).toString(),
      signal,
    })
    const text = await response.text()
    if (response.status === 429) throw new SearchRefusedError('SearXNG refused the search (HTTP 429); its limiter may block this client', retryAfterMs(response))
    if (response.status === 403) throw new WebError('SearXNG answered HTTP 403; add json to search.formats in its settings.yml', 'WEB_PROVIDER_ERROR')
    if (!response.ok) throw new WebError(`SearXNG answered HTTP ${String(response.status)}`, 'WEB_PROVIDER_ERROR')
    if (response.headers.get('content-type')?.includes('json') !== true) {
      throw new WebError('SearXNG did not answer with JSON; check searxngBaseURL', 'WEB_PROVIDER_ERROR')
    }
    const answer: unknown = JSON.parse(text)
    const sources = sourcesOf(field(answer, 'results'), result =>
      toSource(textField(result, 'url'), textField(result, 'title'), textField(result, 'content'), textField(result, 'publishedDate')))
    if (sources === undefined) throw new WebError('SearXNG returned a response without a result list', 'WEB_PROVIDER_ERROR')
    const silent = silentEngines(answer)
    // Without this, a server whose engines all fail looks like a search without matches.
    if (sources.length === 0 && silent !== '') throw new WebError(`SearXNG found nothing, and some of its engines did not answer (${silent})`, 'WEB_PROVIDER_ERROR')
    return sources
  }
}
