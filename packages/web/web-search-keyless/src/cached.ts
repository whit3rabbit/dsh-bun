/**
 * Memory of recent answers, so that a repeated search spends none of a service's allowance.
 * @module @deepseek-ai/dsh-web-search-keyless/cached
 */

import type { WebSearchProvider, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web'

/** How many answers are kept, and for how long. */
export interface CacheLimits {
  /** Lifetime of an answer in milliseconds; 0 keeps none. */
  readonly ttlMs: number
  /** Answers kept; the one unused for longest is dropped first. */
  readonly maxEntries: number
}

/** A provider with the picker texts that every provider in this package has. */
export type DescribedProvider = WebSearchProvider & Required<Pick<WebSearchProvider, 'title' | 'description'>>

/**
 * Registers under the wrapped provider's id and repeats its recent answers.
 * Answers live in this process's memory only and are keyed by the exact query: the providers in this
 * package use no other request field. Failures and empty results are not kept, so asking again can succeed.
 */
export class CachedSearchProvider implements WebSearchProvider {
  readonly id: string
  readonly title: string
  readonly description: NonNullable<WebSearchProvider['description']>
  /** Least recently used first. */
  private readonly answers = new Map<string, { result: WebSearchResult; expiresAt: number }>()

  /**
   * @param provider - answers what is not remembered.
   * @param limits - size and lifetime of the memory.
   */
  constructor(private readonly provider: DescribedProvider, private readonly limits: CacheLimits) {
    this.id = provider.id
    this.title = provider.title
    this.description = provider.description
  }

  available(): boolean {
    return this.provider.available()
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    // A cancelled search goes to the provider, which reports the cancellation without a request.
    const known = signal?.aborted === true ? undefined : this.answers.get(request.query)
    if (known !== undefined && known.expiresAt > Date.now()) {
      this.keep(request.query, known)
      return known.result
    }
    const result = await this.provider.search(request, signal)
    if (this.limits.ttlMs > 0 && result.sources.length > 0) {
      this.keep(request.query, { result, expiresAt: Date.now() + this.limits.ttlMs })
    }
    return result
  }

  /** Store an answer as the most recently used one. */
  private keep(query: string, answer: { result: WebSearchResult; expiresAt: number }): void {
    this.answers.delete(query)
    this.answers.set(query, answer)
    for (const oldest of this.answers.keys()) {
      if (this.answers.size <= this.limits.maxEntries) break
      this.answers.delete(oldest)
    }
  }
}
