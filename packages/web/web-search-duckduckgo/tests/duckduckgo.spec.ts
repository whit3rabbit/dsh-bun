import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebService from '@deepseek-ai/dsh-web'
import * as plugin from '@deepseek-ai/dsh-web-search-duckduckgo'
import { DuckDuckGoSearchProvider, parseResults } from '../src/provider.ts'

const options = { region: '', safeSearch: 'moderate', timeoutMs: 1000, minIntervalMs: 0 } as const

/** One result block with the class names and nesting of the live page. */
function result(href: string, title: string, snippet?: string, kind = 'web-result'): string {
  return `<div class="result results_links results_links_deep ${kind} "><div class="links_main links_deep result__body">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="${href}">${title}</a></h2>
    <a class="result__url" href="${href}">shown address</a>
    ${snippet === undefined ? '' : `<a class="result__snippet" href="${href}">${snippet}</a>`}</div></div>`
}

function respond(body: string, status = 200) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(body, { status }))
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

describe('plugin', () => {
  it('serves ctx.web searches, bounded by the request, until it is disposed', async () => {
    respond(result('https://a.test/', 'A') + result('https://b.test/', 'B'))
    const ctx = new Context()
    try {
      await ctx.plugin(WebService, { searchProvider: 'duckduckgo' }).await()
      const fiber = ctx.plugin(plugin, {})
      await fiber.await()
      expect(await ctx.web.search({ query: 'q', maxResults: 1 })).toEqual({ sources: [{ url: 'https://a.test/', title: 'A' }], truncated: true })
      await fiber.dispose()
      await expect(ctx.web.search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rejects an unknown filter and a useless timeout', () => {
    expect(plugin.Config['~standard'].validate({ safeSearch: 'none' })).toHaveProperty('issues')
    expect(plugin.Config['~standard'].validate({ timeoutMs: 0 })).toHaveProperty('issues')
  })
})
