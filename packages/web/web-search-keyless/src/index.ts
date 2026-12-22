/**
 * Web search without accounts or keys: DuckDuckGo, with the free tiers of
 * other services as fallbacks. Contributes to the `ctx.web` registry without owning the service.
 * @module @deepseek-ai/dsh-web-search-keyless
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-web'
import { DuckDuckGoSearchProvider } from './duckduckgo.ts'
import type { SafeSearch } from './duckduckgo.ts'
import { FallbackSearchProvider } from './fallback.ts'
import { ExaSearchProvider, FirecrawlSearchProvider, KeenableSearchProvider, ParallelSearchProvider } from './services.ts'
import type { PacedSearchProvider } from './paced.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-keyless'

/** The web service the providers register with. */
export const inject = ['web']

const FALLBACK_IDS = ['parallel', 'exa', 'firecrawl', 'keenable'] as const

/** Service that can stand in for DuckDuckGo. */
export type FallbackId = typeof FALLBACK_IDS[number]

/** Plugin config; every field has a default. */
export interface Config {
  /** Services that take turns when DuckDuckGo refuses, fails, or has a long queue. Empty uses DuckDuckGo alone. */
  fallbacks?: FallbackId[]
  /** DuckDuckGo region code such as `us-en`. Empty lets DuckDuckGo choose. */
  region?: string
  /** DuckDuckGo's adult-content filter. */
  safeSearch?: SafeSearch
  /** Limit on one search request, in milliseconds. */
  timeoutMs?: number
  /** Shortest time between the starts of two DuckDuckGo requests, in milliseconds. */
  minIntervalMs?: number
  /** Shortest time between the starts of two requests to the same fallback, in milliseconds. */
  fallbackIntervalMs?: number
  /** Longest wait for a service's turn before the next one is asked, in milliseconds. */
  maxWaitMs?: number
  /** How long DuckDuckGo is left alone after refusing, in milliseconds, unless it names a time itself. */
  cooldownMs?: number
  /** The same for a fallback. */
  fallbackCooldownMs?: number
}

const milliseconds = (min: number, max: number, fallback: number): z<number> => z.number().step(1).min(min).max(max).default(fallback)

export const Config: z<Config> = z.object({
  fallbacks: z.array(z.union(FALLBACK_IDS)).default([...FALLBACK_IDS]),
  region: z.string().default(''),
  safeSearch: z.union(['strict', 'moderate', 'off'] as const).default('moderate'),
  timeoutMs: milliseconds(1, 2_147_483_647, 15_000),
  minIntervalMs: milliseconds(0, 60_000, 3_000),
  fallbackIntervalMs: milliseconds(0, 60_000, 2_000),
  maxWaitMs: milliseconds(0, 600_000, 10_000),
  cooldownMs: milliseconds(0, 86_400_000, 600_000),
  fallbackCooldownMs: milliseconds(0, 86_400_000, 60_000),
})

/**
 * Register the providers with `ctx.web`. Each fallback can also be selected on its own.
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
  }
  const fallbacks = [...new Set(options.fallbacks)].map(id => services[id])
  const duckDuckGo = new DuckDuckGoSearchProvider(options, onRefused)
  ctx.web.registerSearchProvider(new FallbackSearchProvider(duckDuckGo, fallbacks, options.maxWaitMs))
  for (const service of Object.values(services)) ctx.web.registerSearchProvider(service)
}
