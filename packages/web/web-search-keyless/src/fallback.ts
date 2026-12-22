/**
 * DuckDuckGo search that moves on to other keyless services.
 * @module @deepseek-ai/dsh-web-search-keyless/fallback
 */

import { WebError } from '@deepseek-ai/dsh-web'
import type { WebSearchProvider, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web'
import type { PacedSearchProvider } from './paced.ts'

/**
 * Registers under the main provider's id and asks the fallbacks when it refuses, fails, or has a long queue.
 * Each search that needs a fallback starts at the next one, so that no service's allowance carries the whole load.
 * An empty result list is an answer and is returned.
 */
export class FallbackSearchProvider implements WebSearchProvider {
  readonly id: string
  readonly title: string
  readonly description: NonNullable<WebSearchProvider['description']>

  /**
   * @param main - the provider every search asks first.
   * @param fallbacks - the providers that take turns when it does not answer.
   * @param maxWaitMs - longest wait for one provider's turn while another provider remains.
   * @param nextFallback - index of the fallback to start with; random, so that processes spread out.
   */
  constructor(
    private readonly main: PacedSearchProvider,
    private readonly fallbacks: readonly PacedSearchProvider[],
    private readonly maxWaitMs: number,
    private nextFallback = Math.floor(Math.random() * fallbacks.length),
  ) {
    const names = fallbacks.map(provider => provider.title).join(', ')
    this.id = main.id
    this.title = main.title
    this.description = fallbacks.length === 0 ? main.description : {
      en: `Free, with no account or key. When DuckDuckGo refuses or is busy, the query goes to one of: ${names}.`,
      zh: `免费，无需账号或密钥。DuckDuckGo 拒绝或繁忙时，搜索词会发送给以下服务之一：${names}。`,
      ja: `無料で、アカウントやキーは不要です。DuckDuckGo が拒否したとき、または混み合っているときは、次のいずれかに送信されます：${names}。`,
      es: `Gratis, sin cuenta ni clave. Si DuckDuckGo rechaza la búsqueda o está ocupado, se envía a uno de estos servicios: ${names}.`,
      fr: `Gratuit, sans compte ni clé. Si DuckDuckGo refuse ou est occupé, la recherche est envoyée à l’un de ces services : ${names}.`,
      de: `Kostenlos, ohne Konto oder Schlüssel. Wenn DuckDuckGo ablehnt oder ausgelastet ist, geht die Suche an einen dieser Dienste: ${names}.`,
      ru: `Бесплатно, без аккаунта и ключа. Если DuckDuckGo отказывает или занят, запрос отправляется в один из сервисов: ${names}.`,
      pt: `Gratuito, sem conta nem chave. Se o DuckDuckGo recusar ou estiver ocupado, a pesquisa vai para um destes serviços: ${names}.`,
    }
  }

  available(): boolean {
    return true
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const failures: WebError[] = []
    const order = [this.main]
    for (const [index, provider] of order.entries()) {
      try {
        return await provider.search(request, signal, index === this.fallbacks.length ? undefined : this.maxWaitMs)
      } catch (error) {
        if (!(error instanceof WebError) || error.code === 'WEB_ABORTED') throw error
        failures.push(error)
        // Take a turn in the rotation only when a fallback is needed.
        if (index === 0) order.push(...this.rotation())
      }
    }
    const [only, ...others] = failures
    if (only !== undefined && others.length === 0) throw only
    throw new WebError(`No search provider answered. ${failures.map(failure => failure.message).join('; ')}`, 'WEB_PROVIDER_ERROR', { cause: failures })
  }
  /** The fallbacks from the next one on. */
  private rotation(): PacedSearchProvider[] {
    const start = this.nextFallback
    this.nextFallback = (start + 1) % Math.max(this.fallbacks.length, 1)
    return [...this.fallbacks.slice(start), ...this.fallbacks.slice(0, start)]
  }
}
