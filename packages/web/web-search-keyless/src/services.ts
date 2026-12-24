/**
 * Keyless search through the free anonymous tiers of Parallel, Exa, Firecrawl, Keenable, and Tavily.
 * @module @deepseek-ai/dsh-web-search-keyless/services
 */

import { WebError } from '@deepseek-ai/dsh-web'
import type { WebSearchProvider, WebSearchSource } from '@deepseek-ai/dsh-web'
import { PacedSearchProvider, SearchRefusedError, USER_AGENT, retryAfterMs } from './paced.ts'

/** Statuses with which these services turn away anonymous clients; Tavily adds 432 and 433 for spent allowances. */
const REFUSED = new Set([401, 402, 403, 429, 432, 433])

/**
 * Read one property of parsed JSON.
 * @param value - the parsed value.
 * @param key - property name or array index.
 * @returns the property; undefined when the value is not an object.
 */
export function field(value: unknown, key: string | number): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) as unknown : undefined
}

/**
 * Read the text of one property.
 * @param value - the parsed value.
 * @param key - property name.
 * @returns the trimmed text; undefined when it is empty or not a string.
 */
export function textField(value: unknown, key: string): string | undefined {
  const text = field(value, key)
  return typeof text === 'string' && text.trim() !== '' ? text.trim() : undefined
}

/**
 * Build a source from service output, dropping what is unusable.
 * @param url - address of the page.
 * @param title - its title.
 * @param summary - excerpt for the model.
 * @param published - publication date.
 * @returns the source; an empty list when the address is not an HTTP(S) one.
 */
export function toSource(
  url: string | undefined, title: string | undefined, summary: string | undefined, published: string | undefined,
): WebSearchSource[] {
  const parsed = url === undefined ? null : URL.parse(url)
  if (parsed === null || !/^https?:$/u.test(parsed.protocol)) return []
  return [{
    url: parsed.href,
    // Consumers show the title on one line.
    ...title === undefined ? {} : { title: title.replace(/\s+/gu, ' ') },
    ...summary === undefined ? {} : { summary },
    ...published === undefined || Number.isNaN(Date.parse(published)) ? {} : { publishedAt: published },
  }]
}

/**
 * Read a result list.
 * @param results - the list as the service sent it.
 * @param read - reads one result.
 * @returns the sources; undefined when the response has no list.
 */
export function sourcesOf(results: unknown, read: (result: unknown) => WebSearchSource[]): WebSearchSource[] | undefined {
  return Array.isArray(results) ? results.flatMap(read) : undefined
}

/**
 * Read the sources in a Parallel `web_search` result.
 * @param text - the tool's text content, a JSON document.
 * @returns the sources; undefined when the document has no result list.
 */
export function parseParallel(text: string): WebSearchSource[] | undefined {
  return sourcesOf(field(JSON.parse(text), 'results'), (result) => {
    const excerpts = field(result, 'excerpts')
    const summary = Array.isArray(excerpts) ? excerpts.filter(excerpt => typeof excerpt === 'string').join(' ').trim() : ''
    return toSource(textField(result, 'url'), textField(result, 'title'), summary === '' ? undefined : summary, textField(result, 'publish_date'))
  })
}

/**
 * Read the sources in an Exa `web_search_exa` result.
 * @param text - the tool's text content: blocks that each start with `Title:` and `URL:` lines.
 * @returns the sources; undefined when the text has neither results nor Exa's no-results sentence.
 */
export function parseExa(text: string): WebSearchSource[] | undefined {
  if (text.startsWith('No search results found')) return []
  const blocks = text.split(/^(?=Title: .*\nURL: )/mu).filter(block => block.startsWith('Title: '))
  if (blocks.length === 0) return undefined
  return blocks.flatMap((block) => {
    const [head = '', ...highlights] = block.split(/^Highlights:$/mu)
    const line = (label: string): string | undefined => new RegExp(`^${label}: (.+)$`, 'mu').exec(head)?.[1]?.trim()
    const summary = highlights.join('').replace(/\n---\s*$/u, '').trim()
    return toSource(line('URL'), line('Title'), summary === '' ? undefined : summary, line('Published'))
  })
}

/** Picker description of a service with a free anonymous tier. */
function freeTier(service: string): NonNullable<WebSearchProvider['description']> {
  return {
    en: `Free at low limits, with no account or key. Search queries are sent to ${service}.`,
    zh: `在较低限额内免费，无需账号或密钥。搜索词会发送给 ${service}。`,
    ja: `低い上限の範囲で無料で、アカウントやキーは不要です。検索語は ${service} に送信されます。`,
    es: `Gratis con límites bajos, sin cuenta ni clave. Las búsquedas se envían a ${service}.`,
    fr: `Gratuit avec des limites basses, sans compte ni clé. Les recherches sont envoyées à ${service}.`,
    de: `Kostenlos mit niedrigen Limits, ohne Konto oder Schlüssel. Suchanfragen werden an ${service} gesendet.`,
    ru: `Бесплатно с низкими лимитами, без аккаунта и ключа. Запросы отправляются в ${service}.`,
    pt: `Gratuito com limites baixos, sem conta nem chave. As pesquisas são enviadas para ${service}.`,
  }
}

/** A service that answers one JSON request per search. */
abstract class JsonSearchProvider extends PacedSearchProvider {
  protected abstract readonly endpoint: string
  protected readonly headers: Readonly<Record<string, string>> = {}
  protected abstract body(query: string): object
  protected abstract read(response: Response, text: string): WebSearchSource[] | undefined

  protected async request(query: string, signal: AbortSignal): Promise<WebSearchSource[]> {
    const response = await fetch(this.endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: { 'accept': 'application/json, text/event-stream', 'content-type': 'application/json', 'user-agent': USER_AGENT, ...this.headers },
      body: JSON.stringify(this.body(query)),
      signal,
    })
    const text = await response.text()
    if (REFUSED.has(response.status)) throw new SearchRefusedError(`${this.title} refused the search (HTTP ${String(response.status)})`, retryAfterMs(response))
    if (!response.ok) throw new WebError(`${this.title} answered HTTP ${String(response.status)}`, 'WEB_PROVIDER_ERROR')
    const sources = this.read(response, text)
    if (sources === undefined) throw new WebError(`${this.title} returned a response without readable results; its format may have changed`, 'WEB_PROVIDER_ERROR')
    return sources
  }
}

/** A search tool on a public MCP server that accepts calls without a session. */
abstract class McpSearchProvider extends JsonSearchProvider {
  protected abstract readonly tool: string
  protected abstract toolArguments(query: string): object
  protected abstract parse(text: string): WebSearchSource[] | undefined

  protected body(query: string): object {
    return { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: this.tool, arguments: this.toolArguments(query) } }
  }

  protected read(response: Response, body: string): WebSearchSource[] | undefined {
    const result = field(this.message(response, body), 'result')
    // Exa reports its anonymous limit as a tool result with this flag.
    if (field(field(result, '_meta'), 'ai.exa/rateLimited') === true) throw new SearchRefusedError(`${this.title} refused the search (rate limit)`, retryAfterMs(response))
    const text = textField(field(field(result, 'content'), 0), 'text')
    if (field(result, 'isError') === true) throw new WebError(`${this.title} failed: ${text?.slice(0, 300) ?? 'no reason given'}`, 'WEB_PROVIDER_ERROR')
    return text === undefined ? undefined : this.parse(text)
  }

  /** The JSON-RPC response, sent either as the body or as one server-sent event. */
  private message(response: Response, body: string): unknown {
    if (response.headers.get('content-type')?.startsWith('text/event-stream') !== true) return JSON.parse(body)
    const data = body.split(/\r\n|\r|\n/u).find(line => line.startsWith('data:'))
    return data === undefined ? undefined : JSON.parse(data.slice('data:'.length))
  }
}

/** Searches Parallel. */
export class ParallelSearchProvider extends McpSearchProvider {
  readonly id = 'parallel'
  readonly title = 'Parallel'
  readonly description = freeTier(this.title)
  protected readonly endpoint = 'https://mcp.parallel.ai/mcp'
  protected readonly tool = 'web_search'
  protected readonly parse = parseParallel

  protected toolArguments(query: string): object {
    // The optional session_id and client_model fields only serve correlation and analytics.
    return { objective: query, search_queries: [query] }
  }
}

/** Searches Exa. */
export class ExaSearchProvider extends McpSearchProvider {
  readonly id = 'exa'
  readonly title = 'Exa'
  readonly description = freeTier(this.title)
  protected readonly endpoint = 'https://mcp.exa.ai/mcp'
  protected readonly tool = 'web_search_exa'
  protected readonly parse = parseExa

  protected toolArguments(query: string): object {
    return { query, objective: query }
  }
}

/** Searches Firecrawl. */
export class FirecrawlSearchProvider extends JsonSearchProvider {
  readonly id = 'firecrawl'
  readonly title = 'Firecrawl'
  readonly description = freeTier(this.title)
  protected readonly endpoint = 'https://api.firecrawl.dev/v2/search'

  protected body(query: string): object {
    return { query, limit: 10 }
  }

  protected read(_response: Response, text: string): WebSearchSource[] | undefined {
    return sourcesOf(field(field(JSON.parse(text), 'data'), 'web'), result =>
      toSource(textField(result, 'url'), textField(result, 'title'), textField(result, 'description'), undefined))
  }
}

/** Searches Keenable. */
export class KeenableSearchProvider extends JsonSearchProvider {
  readonly id = 'keenable'
  readonly title = 'Keenable'
  readonly description = freeTier(this.title)
  protected readonly endpoint = 'https://api.keenable.ai/v1/search/public'
  /** Keenable rejects keyless requests that do not name an app. */
  protected override readonly headers = { 'x-keenable-title': 'agent-client' }

  protected body(query: string): object {
    return { query }
  }

  protected read(_response: Response, text: string): WebSearchSource[] | undefined {
    return sourcesOf(field(JSON.parse(text), 'results'), result =>
      toSource(textField(result, 'url'), textField(result, 'title'), textField(result, 'snippet'), textField(result, 'published_at')))
  }
}

/** Searches Tavily. */
export class TavilySearchProvider extends JsonSearchProvider {
  readonly id = 'tavily'
  readonly title = 'Tavily'
  readonly description = freeTier(this.title)
  protected readonly endpoint = 'https://api.tavily.com/search'
  /** Without this header Tavily asks for an API key. */
  protected override readonly headers = { 'x-tavily-access-mode': 'keyless' }

  protected body(query: string): object {
    return { query, max_results: 10, include_published_date: true }
  }

  protected read(_response: Response, text: string): WebSearchSource[] | undefined {
    return sourcesOf(field(JSON.parse(text), 'results'), (result) => {
      // Tavily writes HTTP dates; sources carry ISO 8601.
      const published = Date.parse(textField(result, 'published_date') ?? '')
      return toSource(textField(result, 'url'), textField(result, 'title'), textField(result, 'content'),
        Number.isNaN(published) ? undefined : new Date(published).toISOString())
    })
  }
}
