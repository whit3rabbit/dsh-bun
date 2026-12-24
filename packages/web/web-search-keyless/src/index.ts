/**
 * Web search without accounts or keys: DuckDuckGo, with the free tiers of
 * other services as fallbacks, or a SearXNG server the user names. Contributes to the `ctx.web` registry without owning the service.
 * @module @deepseek-ai/dsh-web-search-keyless
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-web'
import { CachedSearchProvider } from './cached.ts'
import type { DescribedProvider } from './cached.ts'
import { DuckDuckGoSearchProvider } from './duckduckgo.ts'
import type { SafeSearch } from './duckduckgo.ts'
import { FallbackSearchProvider } from './fallback.ts'
import { ExaSearchProvider, FirecrawlSearchProvider, KeenableSearchProvider, ParallelSearchProvider, TavilySearchProvider } from './services.ts'
import type { PacedSearchProvider } from './paced.ts'
import { SearxngSearchProvider } from './searxng.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-keyless'

/** The web service the providers register with. */
export const inject = ['web']

const FALLBACK_IDS = ['parallel', 'exa', 'firecrawl', 'keenable', 'tavily'] as const

/** Service that can stand in for DuckDuckGo. */
export type FallbackId = typeof FALLBACK_IDS[number]

/** Plugin config; every field has a default. */
export interface Config {
  /** Services that take turns when DuckDuckGo refuses, fails, or has a long queue. Empty uses DuckDuckGo alone. */
  fallbacks?: FallbackId[]
  /** Address of a SearXNG server, which adds the `searxng` provider. Empty adds none. */
  searxngBaseURL?: string
  /** DuckDuckGo region code such as `us-en`. Empty lets DuckDuckGo choose. */
  region?: string
  /** DuckDuckGo's adult-content filter. */
  safeSearch?: SafeSearch
  /** Limit on one search request, in milliseconds. */
  timeoutMs?: number
  /** Shortest time between the starts of two DuckDuckGo requests, in milliseconds. */
  minIntervalMs?: number
  /** Shortest time between the starts of two requests to the same fallback or to SearXNG, in milliseconds. */
  fallbackIntervalMs?: number
  /** Longest wait for a service's turn before the next one is asked, in milliseconds. */
  maxWaitMs?: number
  /** How long DuckDuckGo is left alone after refusing, in milliseconds, unless it names a time itself. */
  cooldownMs?: number
  /** The same for a fallback and for SearXNG. */
  fallbackCooldownMs?: number
  /** How long a provider's answer to a query is repeated from memory, in milliseconds. 0 asks every time. */
  cacheTtlMs?: number
  /** Answers each provider keeps in memory. */
  cacheMaxEntries?: number
}

const milliseconds = (min: number, max: number, fallback: number): z<number> => z.number().step(1).min(min).max(max).default(fallback)

export const Config: z<Config> = z.object({
  fallbacks: z.array(z.union(FALLBACK_IDS)).default([...FALLBACK_IDS]),
  searxngBaseURL: z.string().default(''),
  region: z.string().default(''),
  safeSearch: z.union(['strict', 'moderate', 'off'] as const).default('moderate'),
  timeoutMs: milliseconds(1, 2_147_483_647, 15_000),
  minIntervalMs: milliseconds(0, 60_000, 3_000),
  fallbackIntervalMs: milliseconds(0, 60_000, 2_000),
  maxWaitMs: milliseconds(0, 600_000, 10_000),
  cooldownMs: milliseconds(0, 86_400_000, 600_000),
  fallbackCooldownMs: milliseconds(0, 86_400_000, 60_000),
  cacheTtlMs: milliseconds(0, 86_400_000, 300_000),
  cacheMaxEntries: z.number().step(1).min(1).max(10_000).default(50),
})

/**
 * Register the providers with `ctx.web`. Each fallback can also be selected on its own. SearXNG is never a fallback.
 * @param ctx - plugin context.
 * @param config - validated config with every default filled.
 */
export function apply(ctx: Context, config: Config): void {
  const options = config as Required<Config>
  const onRefused = (title: string, waitMs: number): void => {
    ctx.logger.info(`web search: ${title} refused a search and is left alone for ${String(Math.round(waitMs / 1000))} s`)
  }
  const pace = { timeoutMs: options.timeoutMs, minIntervalMs: options.fallbackIntervalMs, cooldownMs: options.fallbackCooldownMs }
  const services: Record<FallbackId, PacedSearchProvider> = {
    parallel: new ParallelSearchProvider(pace, onRefused),
    exa: new ExaSearchProvider(pace, onRefused),
    firecrawl: new FirecrawlSearchProvider(pace, onRefused),
    keenable: new KeenableSearchProvider(pace, onRefused),
    tavily: new TavilySearchProvider(pace, onRefused),
  }
  const fallbacks = [...new Set(options.fallbacks)].map(id => services[id])
  const duckDuckGo = new DuckDuckGoSearchProvider(options, onRefused)
  const providers: DescribedProvider[] = [new FallbackSearchProvider(duckDuckGo, fallbacks, options.maxWaitMs), ...Object.values(services)]
  if (options.searxngBaseURL !== '') providers.push(new SearxngSearchProvider(options.searxngBaseURL, pace, onRefused))
  const limits = { ttlMs: options.cacheTtlMs, maxEntries: options.cacheMaxEntries }
  for (const provider of providers) ctx.web.registerSearchProvider(new CachedSearchProvider(provider, limits))
}
