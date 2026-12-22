/**
 * DuckDuckGo `WebSearchProvider` plugin. It contributes to the `ctx.web`
 * registry without owning the service.
 * @module @deepseek-ai/dsh-web-search-duckduckgo
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-web'
import { DuckDuckGoSearchProvider } from './provider.ts'
import type { SafeSearch } from './provider.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-duckduckgo'

/** The web service this provider registers with. */
export const inject = ['web']

/** Plugin config; every field has a default. */
export interface Config {
  /** DuckDuckGo region code such as `us-en`. Empty lets DuckDuckGo choose. */
  region?: string
  /** Adult-content filter. */
  safeSearch?: SafeSearch
  /** Limit on one search request, in milliseconds. */
  timeoutMs?: number
  /** Shortest time between the starts of two requests, in milliseconds. DuckDuckGo refuses bursts. */
  minIntervalMs?: number
}

export const Config: z<Config> = z.object({
  region: z.string().default(''),
  safeSearch: z.union(['strict', 'moderate', 'off'] as const).default('moderate'),
  timeoutMs: z.number().step(1).min(1).max(2_147_483_647).default(15_000),
  minIntervalMs: z.number().step(1).min(0).max(60_000).default(2_000),
})

/**
 * Register the DuckDuckGo search provider with `ctx.web`.
 * @param ctx - plugin context.
 * @param config - validated config with every default filled.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.web.registerSearchProvider(new DuckDuckGoSearchProvider(config as Required<Config>))
}
