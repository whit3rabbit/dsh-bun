import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebService from '@deepseek-ai/dsh-web'
import type { WebSearchProvider } from '@deepseek-ai/dsh-web'
import * as plugin from '@deepseek-ai/dsh-web-search-keyless'
import { CachedSearchProvider } from '../src/cached.ts'
import { DuckDuckGoSearchProvider, parseResults } from '../src/duckduckgo.ts'
import { FallbackSearchProvider } from '../src/fallback.ts'
import { SearxngSearchProvider, searchEndpoint } from '../src/searxng.ts'
import {
  ExaSearchProvider, FirecrawlSearchProvider, KeenableSearchProvider, ParallelSearchProvider, TavilySearchProvider, parseExa, parseParallel,
} from '../src/services.ts'

const pace = { timeoutMs: 1000, minIntervalMs: 0, cooldownMs: 0 } as const
const options = { ...pace, region: '', safeSearch: 'moderate' } as const

/** One result block with the class names and nesting of the live page. */
function result(href: string, title: string, snippet?: string, kind = 'web-result'): string {
  return `<div class="result results_links results_links_deep ${kind} "><div class="links_main links_deep result__body">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="${href}">${title}</a></h2>
    <a class="result__url" href="${href}">shown address</a>
    ${snippet === undefined ? '' : `<a class="result__snippet" href="${href}">${snippet}</a>`}</div></div>`
}

function respond(body: string, status = 200) {
  const fetch = vi.fn<(...args: Parameters<typeof globalThis.fetch>) => Promise<Response>>(async () => new Response(body, { status }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => { vi.unstubAllGlobals() })

describe('parseResults', () => {
  it('reads titles, addresses and snippets, decoding entities once', () => {
    expect(parseResults(result('https://a.test/?x=1&amp;y=2', 'A &amp; <b>B</b>', 'It&#x27;s\n  &amp;lt;b&amp;gt;'))).toEqual([
      { url: 'https://a.test/?x=1&y=2', title: 'A & B', snippet: 'It\'s &lt;b&gt;' },
    ])
  })

  it('keeps each snippet with its own result when another has none', () => {
    expect(parseResults(result('https://a.test/', 'A') + result('https://b.test/', 'B', 'about b'))).toEqual([
      { url: 'https://a.test/', title: 'A' },
      { url: 'https://b.test/', title: 'B', snippet: 'about b' },
    ])
  })

  it('leaves out ads, duplicates, DuckDuckGo pages and non-HTTP links', () => {
    const page = [
      result('https://duckduckgo.com/y.js?ad_domain=shop.test', 'Ad', 'buy', 'result--ad'),
      result('https://a.test/', 'A'), result('https://a.test/', 'A again'),
      result('https://duckduckgo.com/settings', 'Settings'), result('javascript:alert(1)', 'Script'),
    ].join('')
    expect(parseResults(page)).toEqual([{ url: 'https://a.test/', title: 'A' }])
  })

  it('unwraps redirect links', () => {
    expect(parseResults(result('//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.test%2Fp&amp;rut=1', 'A'))).toEqual([{ url: 'https://a.test/p', title: 'A' }])
  })

  it('tells an empty result list from a page it cannot read', () => {
    expect(parseResults('<span class=\'no-results\'></span>')).toEqual([])
    expect(parseResults('<html>something else</html>')).toBeUndefined()
  })
})

describe('DuckDuckGoSearchProvider', () => {
  it('posts the query without following redirects or posing as a browser', async () => {
    const fetch = respond(result('https://a.test/', 'A'))
    await new DuckDuckGoSearchProvider({ ...options, region: 'us-en', safeSearch: 'strict' }).search({ query: 'a & b' })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('https://html.duckduckgo.com/html/')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', body: 'q=a+%26+b&kp=1&kl=us-en', headers: { 'user-agent': 'agent-client/1.0' } })
  })

  it('accepts results that mention a challenge and rejects the challenge page', async () => {
    const provider = new DuckDuckGoSearchProvider(options)
    respond(result('https://a.test/', 'Weekly coding challenge', 'anomaly'))
    expect((await provider.search({ query: 'q' })).sources).toHaveLength(1)
    respond('<form id="challenge-form"></form>', 202)
    await expect(provider.search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR', message: expect.stringContaining('automated traffic') as string })
  })

  it('reports HTTP errors, unreadable pages and network failures', async () => {
    const provider = new DuckDuckGoSearchProvider(options)
    respond('', 503)
    await expect(provider.search({ query: 'q' })).rejects.toThrow('HTTP 503')
    respond('<html></html>')
    await expect(provider.search({ query: 'q' })).rejects.toThrow('format may have changed')
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('no route') }))
    await expect(provider.search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR', message: 'DuckDuckGo request failed: no route' })
  })

  it('tells a cancelled search from one that ran out of time', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => await new Promise((_resolve, reject) => {
      const fail = (): void => { reject(init.signal!.reason as Error) }
      if (init.signal!.aborted) fail()
      else init.signal!.addEventListener('abort', fail)
    })))
    await expect(new DuckDuckGoSearchProvider(options).search({ query: 'q' }, AbortSignal.abort())).rejects.toMatchObject({ code: 'WEB_ABORTED' })
    await expect(new DuckDuckGoSearchProvider({ ...options, timeoutMs: 5 }).search({ query: 'q' })).rejects.toThrow('within 5 ms')
  })
})

describe('pacing', () => {
  it('spaces out searches sent together', async () => {
    const fetch = respond(result('https://a.test/', 'A'))
    const starts: number[] = []
    fetch.mockImplementation(async () => { starts.push(performance.now()); return new Response(result('https://a.test/', 'A')) })
    const provider = new DuckDuckGoSearchProvider({ ...options, minIntervalMs: 40 })
    await Promise.all(['a', 'b', 'c'].map(async query => await provider.search({ query })))
    expect(starts).toHaveLength(3)
    // Timers and the wall clock may disagree by a few milliseconds.
    for (const [index, start] of starts.slice(1).entries()) expect(start - starts[index]!).toBeGreaterThan(30)
  })

  it('drops a waiting search as soon as it is cancelled, without using a turn', async () => {
    const fetch = respond(result('https://a.test/', 'A'))
    const provider = new DuckDuckGoSearchProvider({ ...options, minIntervalMs: 60_000 })
    await provider.search({ query: 'a' })
    const controller = new AbortController()
    const waiting = provider.search({ query: 'b' }, controller.signal)
    controller.abort()
    await expect(waiting).rejects.toMatchObject({ code: 'WEB_ABORTED' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

const SERVICES = ['duckduckgo', 'parallel', 'exa', 'firecrawl', 'keenable', 'tavily'] as const

/** Answer by service, recording which one each request went to. */
function serve(answers: Partial<Record<typeof SERVICES[number], () => Response>>): string[] {
  const asked: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const service = SERVICES.find(id => new URL(url).hostname.includes(id))!
    asked.push(service)
    return answers[service]?.() ?? new Response('', { status: 500 })
  }))
  return asked
}
const page = (): Response => new Response(result('https://ddg.test/', 'D'))
const challenge = (): Response => new Response('<form id="challenge-form"></form>', { status: 202 })
const rpc = (value: object, init?: ResponseInit): Response => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...value }), init)
const parallel = (): Response => rpc({ result: { content: [{ type: 'text', text: '{"results":[{"url":"https://par.test/","title":"P"}]}' }] } })
const exa = (): Response => new Response(
  `event: message\r\ndata: ${JSON.stringify({ result: { content: [{ type: 'text', text: 'Title: E\nURL: https://exa.test/\n' }] } })}\r\n\r\n`,
  { headers: { 'content-type': 'text/event-stream' } },
)
const urls = (found: { sources: readonly { url: string }[] }): string[] => found.sources.map(source => source.url)

describe('Parallel and Exa', () => {
  it('read their result formats', () => {
    expect(parseParallel(JSON.stringify({ results: [
      { url: 'https://a.test/', title: 'A', publish_date: '2026-12-18', excerpts: ['one', 'two'] }, { url: 'javascript:x' }, null,
    ] }))).toEqual([{ url: 'https://a.test/', title: 'A', summary: 'one two', publishedAt: '2026-12-18' }])
    expect(parseParallel('{}')).toBeUndefined()
    expect(parseExa([
      'Title: A\nURL: https://a.test/\nPublished: 2026-12-18T21:50:00.000Z\nAuthor: N/A\nHighlights:\none\n\n---\n\ntwo',
      'Title: B\nURL: https://b.test/\nPublished: N/A\nAuthor: N/A\nHighlights:\nthree',
    ].join('\n\n---\n\n'))).toEqual([
      { url: 'https://a.test/', title: 'A', summary: 'one\n\n---\n\ntwo', publishedAt: '2026-12-18T21:50:00.000Z' },
      { url: 'https://b.test/', title: 'B', summary: 'three' },
    ])
    expect(parseExa('No search results found. Please try a different query.')).toEqual([])
    expect(parseExa('something else')).toBeUndefined()
  })

  it('search through JSON and event-stream responses', async () => {
    serve({ parallel, exa })
    expect(urls(await new ParallelSearchProvider(pace).search({ query: 'q' }))).toEqual(['https://par.test/'])
    expect(urls(await new ExaSearchProvider(pace).search({ query: 'q' }))).toEqual(['https://exa.test/'])
  })

  it('send no session, model or key', async () => {
    serve({ parallel })
    await new ParallelSearchProvider(pace).search({ query: 'q' })
    const init = vi.mocked(fetch).mock.calls[0]![1]!
    expect(JSON.parse(init.body as string)).toMatchObject({ params: { name: 'web_search', arguments: { objective: 'q', search_queries: ['q'] } } })
    expect(init.body).not.toMatch(/session|model/u)
    expect(Object.keys(init.headers!)).toEqual(['accept', 'content-type', 'user-agent'])
  })

  it('report tool errors and unreadable responses', async () => {
    serve({
      exa: () => rpc({ result: { isError: true, content: [{ type: 'text', text: 'bad query' }] } }),
      parallel: () => rpc({ error: { message: 'x' } }),
    })
    await expect(new ExaSearchProvider(pace).search({ query: 'q' })).rejects.toThrow('Exa failed: bad query')
    await expect(new ParallelSearchProvider(pace).search({ query: 'q' })).rejects.toThrow('format may have changed')
  })
})

describe('Firecrawl and Keenable', () => {
  it('read their result formats', async () => {
    serve({
      firecrawl: () => new Response('{"success":true,"data":{"web":[{"url":"https://fire.test/","title":"\\n F\\n G","description":"about f"}]}}'),
      keenable: () => new Response('{"results":[{"url":"https://keen.test/","title":"K","snippet":"about k","published_at":"2026-10-09T00:00:00Z"}]}'),
    })
    expect((await new FirecrawlSearchProvider(pace).search({ query: 'q' })).sources).toEqual([{ url: 'https://fire.test/', title: 'F G', summary: 'about f' }])
    expect((await new KeenableSearchProvider(pace).search({ query: 'q' })).sources).toEqual([
      { url: 'https://keen.test/', title: 'K', summary: 'about k', publishedAt: '2026-10-09T00:00:00Z' },
    ])
    expect(vi.mocked(fetch).mock.calls[1]![1]!.headers).toMatchObject({ 'x-keenable-title': 'agent-client' })
    expect(vi.mocked(fetch).mock.calls[0]![1]!.headers).not.toHaveProperty('authorization')
  })
})

describe('Tavily', () => {
  it('asks for keyless access and reads its result format', async () => {
    serve({ tavily: () => new Response(JSON.stringify({ results: [
      { url: 'https://tav.test/', title: 'T', content: 'about t', published_date: 'Sat, 07 Nov 2026 00:00:00 GMT' },
      { url: 'https://undated.test/', title: 'U', content: '', published_date: null },
    ] })) })
    expect((await new TavilySearchProvider(pace).search({ query: 'q' })).sources).toEqual([
      { url: 'https://tav.test/', title: 'T', summary: 'about t', publishedAt: '2026-11-07T00:00:00.000Z' },
      { url: 'https://undated.test/', title: 'U' },
    ])
    const { headers } = vi.mocked(fetch).mock.calls[0]![1]!
    expect(headers).toMatchObject({ 'x-tavily-access-mode': 'keyless', 'user-agent': 'agent-client/1.0' })
    expect(headers).not.toHaveProperty('authorization')
  })

  it('treats a spent allowance as a refusal', async () => {
    const refused = vi.fn()
    serve({ tavily: () => new Response('{}', { status: 432 }) })
    await expect(new TavilySearchProvider({ ...pace, cooldownMs: 7 }, refused).search({ query: 'q' })).rejects.toThrow('HTTP 432')
    expect(refused).toHaveBeenCalledExactlyOnceWith('Tavily', 7)
  })
})

describe('SearXNG', () => {
  const json = (value: object): Response => Response.json(value)
  const answer = (response: () => Response) => {
    const fetch = vi.fn<(...args: Parameters<typeof globalThis.fetch>) => Promise<Response>>(async () => response())
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const provider = (refused?: (title: string, waitMs: number) => void) => new SearxngSearchProvider('http://127.0.0.1:8888', pace, refused)

  it('finds the search address, keeping a path, and rejects unusable addresses', () => {
    expect(searchEndpoint('http://127.0.0.1:8888').href).toBe('http://127.0.0.1:8888/search')
    expect(searchEndpoint('https://home.test/searxng').href).toBe('https://home.test/searxng/search')
    expect(searchEndpoint('https://home.test/searxng/?x=1#y').href).toBe('https://home.test/searxng/search')
    for (const unusable of ['home.test', 'ftp://home.test', '/searxng']) expect(() => searchEndpoint(unusable)).toThrow('http or https')
    expect(() => searchEndpoint('https://me:hunter2@home.test')).toThrow(/^(?!.*hunter2).*user name or password/u)
  })

  it('sends the query in the body and reads the result format', async () => {
    const fetch = answer(() => json({
      results: [
        { url: 'https://a.test/', title: 'A', content: 'about a', publishedDate: '2026-12-18T00:00:00' },
        { url: 'https://b.test/', title: 'B', content: '', publishedDate: null },
        { url: 'magnet:?xt=1', title: 'C' },
      ],
      unresponsive_engines: [['brave', 'timeout']],
    }))
    expect(await provider().search({ query: 'a & b' })).toEqual({ sources: [
      { url: 'https://a.test/', title: 'A', summary: 'about a', publishedAt: '2026-12-18T00:00:00' },
      { url: 'https://b.test/', title: 'B' },
    ], truncated: false })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toEqual(new URL('http://127.0.0.1:8888/search'))
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', body: 'q=a+%26+b&format=json' })
  })

  it('tells no matches from engines that did not answer', async () => {
    answer(() => json({ results: [], unresponsive_engines: [] }))
    expect(await provider().search({ query: 'q' })).toEqual({ sources: [], truncated: false })
    answer(() => json({ results: [], unresponsive_engines: [['google', 'CAPTCHA'], ['brave', 'timeout']] }))
    await expect(provider().search({ query: 'q' })).rejects.toThrow('google: CAPTCHA, brave: timeout')
    answer(() => json({ results: [] }))
    expect(await provider().search({ query: 'q' })).toEqual({ sources: [], truncated: false })
  })

  it('says what to change on the server, and leaves it alone only after a limit', async () => {
    const refused = vi.fn()
    answer(() => new Response('', { status: 403 }))
    await expect(provider(refused).search({ query: 'q' })).rejects.toThrow('add json to search.formats')
    answer(() => new Response('<html>', { headers: { 'content-type': 'text/html' } }))
    await expect(provider(refused).search({ query: 'q' })).rejects.toThrow('check searxngBaseURL')
    answer(() => new Response('', { status: 502 }))
    await expect(provider(refused).search({ query: 'q' })).rejects.toThrow('HTTP 502')
    answer(() => json({ error: 'No query' }))
    await expect(provider(refused).search({ query: 'q' })).rejects.toThrow('without a result list')
    expect(refused).not.toHaveBeenCalled()
    answer(() => new Response('', { status: 429, headers: { 'retry-after': '5' } }))
    await expect(provider(refused).search({ query: 'q' })).rejects.toThrow('limiter')
    expect(refused).toHaveBeenCalledExactlyOnceWith('SearXNG', 5000)
  })
})

describe('CachedSearchProvider', () => {
  const limits = { ttlMs: 60_000, maxEntries: 2 }
  const cached = (search: WebSearchProvider['search'], options = limits) => {
    const spy = vi.fn(search)
    return { spy, provider: new CachedSearchProvider({ id: 'x', title: 'X', description: { en: 'd' }, available: () => true, search: spy }, options) }
  }
  const found = async ({ query }: { query: string }) => ({ sources: [{ url: `https://${query}.test/` }], truncated: false })

  it('repeats an answer until it expires', async () => {
    vi.useFakeTimers()
    try {
      const { spy, provider } = cached(found)
      expect(provider).toMatchObject({ id: 'x', title: 'X', description: { en: 'd' } })
      const first = await provider.search({ query: 'a' })
      expect(await provider.search({ query: 'a' })).toEqual(first)
      expect(spy).toHaveBeenCalledTimes(1)
      // Reading an answer does not extend its life.
      vi.advanceTimersByTime(60_000)
      await provider.search({ query: 'a' })
      expect(spy).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops the answer unused for longest', async () => {
    const { spy, provider } = cached(found)
    for (const query of ['a', 'b', 'a', 'c', 'a', 'b']) await provider.search({ query })
    expect(spy.mock.calls.map(([request]) => request.query)).toEqual(['a', 'b', 'c', 'b'])
  })

  it('keeps neither failures nor empty results, and nothing without a lifetime', async () => {
    const failing = cached(async () => { throw new Error('down') })
    const empty = cached(async () => ({ sources: [], truncated: false }))
    const off = cached(found, { ttlMs: 0, maxEntries: 2 })
    for (let round = 0; round < 2; round++) {
      await expect(failing.provider.search({ query: 'a' })).rejects.toThrow('down')
      await empty.provider.search({ query: 'a' })
      await off.provider.search({ query: 'a' })
    }
    for (const { spy } of [failing, empty, off]) expect(spy).toHaveBeenCalledTimes(2)
  })

  it('reports a cancellation instead of a remembered answer', async () => {
    serve({ parallel })
    const provider = new CachedSearchProvider(new ParallelSearchProvider(pace), limits)
    await provider.search({ query: 'a' })
    await expect(provider.search({ query: 'a' }, AbortSignal.abort())).rejects.toMatchObject({ code: 'WEB_ABORTED' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('refusals', () => {
  it('leaves a service alone for its cooldown, then asks again', async () => {
    const asked = serve({ duckduckgo: challenge })
    const refused = vi.fn()
    const provider = new DuckDuckGoSearchProvider({ ...options, cooldownMs: 40 }, refused)
    await expect(provider.search({ query: 'a' })).rejects.toThrow('automated traffic')
    await expect(provider.search({ query: 'b' })).rejects.toThrow('not asked again')
    expect(asked).toHaveLength(1)
    expect(refused).toHaveBeenCalledExactlyOnceWith('DuckDuckGo', 40)
    await new Promise(resolve => setTimeout(resolve, 60))
    serve({ duckduckgo: page })
    expect(urls(await provider.search({ query: 'c' }))).toEqual(['https://ddg.test/'])
  })

  it('honors the time a service asks for, and Exa\'s limit flag', async () => {
    const refused = vi.fn()
    serve({
      parallel: () => rpc({ error: {} }, { status: 429, headers: { 'retry-after': '30' } }),
      exa: () => rpc({ result: { isError: true, content: [], _meta: { 'ai.exa/rateLimited': true } } }),
    })
    await expect(new ParallelSearchProvider(pace, refused).search({ query: 'q' })).rejects.toThrow('HTTP 429')
    await expect(new ExaSearchProvider({ ...pace, cooldownMs: 7 }, refused).search({ query: 'q' })).rejects.toThrow('rate limit')
    expect(refused.mock.calls).toEqual([['Parallel', 30_000], ['Exa', 7]])
  })

  it('stops searches already waiting when an earlier one is refused', async () => {
    const asked = serve({ duckduckgo: challenge })
    const provider = new DuckDuckGoSearchProvider({ ...options, minIntervalMs: 20, cooldownMs: 60_000 })
    const outcomes = await Promise.allSettled(['a', 'b', 'c'].map(async query => await provider.search({ query })))
    expect(outcomes.map(outcome => outcome.status)).toEqual(['rejected', 'rejected', 'rejected'])
    expect(asked).toHaveLength(1)
  })
})

describe('FallbackSearchProvider', () => {
  const chain = (maxWaitMs = 1000, minIntervalMs = 0): FallbackSearchProvider => new FallbackSearchProvider(
    new DuckDuckGoSearchProvider({ ...options, minIntervalMs, cooldownMs: 60_000 }),
    [new ParallelSearchProvider(pace), new ExaSearchProvider(pace)], maxWaitMs, 0,
  )

  it('asks only DuckDuckGo while it answers, even with no matches', async () => {
    const asked = serve({ duckduckgo: page })
    expect(urls(await chain().search({ query: 'q' }))).toEqual(['https://ddg.test/'])
    serve({ duckduckgo: () => new Response('<span class=\'no-results\'></span>'), parallel })
    expect(urls(await chain().search({ query: 'q' }))).toEqual([])
    expect(asked).toEqual(['duckduckgo'])
  })

  it('rotates the fallbacks, moves on when one fails, and skips DuckDuckGo during its cooldown', async () => {
    const asked = serve({ duckduckgo: challenge, exa })
    const provider = chain()
    expect(urls(await provider.search({ query: 'a' }))).toEqual(['https://exa.test/'])
    await provider.search({ query: 'b' })
    await provider.search({ query: 'c' })
    expect(asked).toEqual(['duckduckgo', 'parallel', 'exa', 'exa', 'parallel', 'exa'])
  })

  it('sends searches that would wait too long to a fallback', async () => {
    const asked = serve({ duckduckgo: page, parallel, exa: parallel })
    const provider = chain(50, 40)
    const found = await Promise.all(['a', 'b', 'c', 'd'].map(async query => urls(await provider.search({ query }))[0]))
    expect(found).toEqual(['https://ddg.test/', 'https://ddg.test/', 'https://par.test/', 'https://par.test/'])
    expect(asked.filter(service => service === 'duckduckgo')).toHaveLength(2)
  })

  it('names every failure when nothing answers, and does not move on after a cancellation', async () => {
    const asked = serve({ duckduckgo: challenge })
    await expect(chain().search({ query: 'q' })).rejects.toThrow(/DuckDuckGo refused.*Parallel answered HTTP 500.*Exa answered HTTP 500/u)
    asked.length = 0
    await expect(chain().search({ query: 'q' }, AbortSignal.abort())).rejects.toMatchObject({ code: 'WEB_ABORTED' })
    expect(asked).toEqual([])
  })
})

describe('plugin', () => {
  it('serves ctx.web searches, bounded by the request, until it is disposed', async () => {
    respond(result('https://a.test/', 'A') + result('https://b.test/', 'B'))
    const ctx = new Context()
    try {
      await ctx.use(WebService, { searchProvider: 'duckduckgo' })
      const fiber = ctx.use(plugin, {})
      await fiber
      expect(ctx.web.listProviders().search.map(provider => provider.id)).toEqual([...SERVICES])
      expect(await ctx.web.search({ query: 'q', maxResults: 1 })).toEqual({ sources: [{ url: 'https://a.test/', title: 'A' }], truncated: true })
      // The remembered answer is the whole one, not the one cut for the first request.
      expect(urls(await ctx.web.search({ query: 'q', maxResults: 5 }))).toEqual(['https://a.test/', 'https://b.test/'])
      expect(fetch).toHaveBeenCalledTimes(1)
      await fiber.dispose()
      await expect(ctx.web.search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('adds SearXNG only when it has an address, and asks nobody else when it fails', async () => {
    const asked: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => { asked.push(new URL(url).host); return new Response('', { status: 500 }) }))
    const ctx = new Context()
    try {
      await ctx.use(WebService, { searchProvider: 'searxng' })
      await ctx.use(plugin, { searxngBaseURL: 'http://127.0.0.1:8888' })
      expect(ctx.web.listProviders().search.map(provider => provider.id)).toEqual([...SERVICES, 'searxng'])
      await expect(ctx.web.search({ query: 'q' })).rejects.toThrow('SearXNG answered HTTP 500')
      expect(asked).toEqual(['127.0.0.1:8888'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rejects an unknown filter and a useless timeout', () => {
    expect(plugin.Config['~standard'].validate({ safeSearch: 'none' })).toHaveProperty('issues')
    expect(plugin.Config['~standard'].validate({ timeoutMs: 0 })).toHaveProperty('issues')
    expect(plugin.Config['~standard'].validate({ fallbacks: ['bing'] })).toHaveProperty('issues')
    // SearXNG is chosen to keep queries on one server, so it does not mix with the others.
    expect(plugin.Config['~standard'].validate({ fallbacks: ['searxng'] })).toHaveProperty('issues')
    expect(plugin.Config['~standard'].validate({ cacheMaxEntries: 0 })).toHaveProperty('issues')
  })
})
