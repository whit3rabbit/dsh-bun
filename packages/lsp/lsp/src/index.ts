/**
 * Routes LSP queries by final extension. Reserve the provider ID and all extensions atomically and release
 * them together so selection never depends on registration order.
 * @see [Understand the implementation](../README.md#understand-the-implementation)
 * @module @deepseek-ai/dsh-lsp
 */

import { Context, Service } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { LspProviderId } from './brand.ts'
import type {
  LspDiagnostic,
  LspFileChange,
  LspFileEdits,
  LspFileRequest,
  LspProvider,
  LspQueryRequest,
  LspQueryResult,
  LspRenameRequest,
  LspService,
} from './types.ts'

export { LspProviderId } from './brand.ts'
export type {
  LspDiagnostic,
  LspFileChange,
  LspFileEdits,
  LspFileRequest,
  LspHover,
  LspLocation,
  LspOperation,
  LspPosition,
  LspProvider,
  LspProviderQuery,
  LspQueryRequest,
  LspQueryResult,
  LspRange,
  LspRenameRequest,
  LspService,
  LspSeverity,
  LspTextEdit,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    lsp: LspService
  }
}

/**
 * Structured LSP failure. Extends {@link HarnessError} with a stable `code` that callers route on
 * instead of parsing `message`. The seam raises `LSP_INVALID_PROVIDER`, `LSP_CONFLICT`, and
 * `LSP_UNAVAILABLE`; providers raise `LSP_DISPOSED` and `LSP_MALFORMED_RESPONSE`; both raise
 * `LSP_UNSUPPORTED_OPERATION`. Providers and consumers add their own documented codes, so `code`
 * stays open and consumers tolerate codes they do not know.
 */
export class LspError extends HarnessError {
  /**
   * @param message - actionable description of the failure.
   * @param code - stable failure code.
   * @param options - the underlying failure, when one exists.
   */
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'LspError'
  }
}

/**
 * Extract a file's final extension as a normalized, lowercase, leading-dot key (e.g. `Foo.TS` →
 * `.ts`, `foo.d.ts` → `.ts`). Returns `''` for a name with no extension or a leading-dot dotfile
 * (`.bashrc`), which no route ever matches. Splits on both `/` and `\` so a caller's path separator
 * does not change the result.
 * @param filePath - the source path to inspect.
 * @returns the normalized extension, or `''` when there is none.
 */
export function finalExtension(filePath: string): string {
  const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  const base = lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath
  const dot = base.lastIndexOf('.')
  // dot <= 0 covers both "no dot" (-1) and a leading-dot dotfile (0): neither has an extension.
  if (dot <= 0) return ''
  return base.slice(dot).toLowerCase()
}

/** A well-formed normalized extension: a dot followed by one or more non-dot, non-separator chars. */
const EXTENSION_PATTERN = /^\.[^./\\]+$/

/** One selection route: the provider to run plus the language id to synchronize the document with. */
interface Route {
  readonly provider: LspProvider
  readonly languageId: string
}

/**
 * `ctx.lsp`. Holds the id reservations and the extension→route table; both are populated and cleared
 * together per provider so a route always has a live provider.
 */
export class Lsp extends Service implements LspService {
  private readonly providerIds = new Set<LspProviderId>()
  private readonly routes = new Map<string, Route>()

  constructor(ctx: Context) {
    super(ctx, 'lsp')
  }

  registerProvider(provider: LspProvider): () => void {
    // Validate and conflict-check everything BEFORE any mutation: an invalid or conflicting
    // registration must publish nothing (fail-loud, all-or-nothing).
    const id = provider.id
    if (id.trim() === '') {
      throw new LspError('an LSP provider id must be a non-empty string', 'LSP_INVALID_PROVIDER')
    }
    if (this.providerIds.has(id)) {
      throw new LspError(`an LSP provider with id "${id}" is already registered`, 'LSP_CONFLICT')
    }

    const entries = Object.entries(provider.extensionToLanguage)
    if (entries.length === 0) {
      throw new LspError(`LSP provider "${id}" registers no file extensions`, 'LSP_INVALID_PROVIDER')
    }

    // Normalize into this provider's route set, catching intra-provider duplicates (e.g. `.TS` and
    // `.ts`) before checking cross-provider conflicts.
    const pending = new Map<string, Route>()
    for (const [rawExt, languageId] of entries) {
      const ext = normalizeExtension(rawExt)
      if (!EXTENSION_PATTERN.test(ext)) {
        throw new LspError(`LSP provider "${id}" maps an invalid extension "${rawExt}"`, 'LSP_INVALID_PROVIDER')
      }
      if (languageId.trim() === '') {
        throw new LspError(`LSP provider "${id}" maps extension "${ext}" to an empty language id`, 'LSP_INVALID_PROVIDER')
      }
      if (pending.has(ext)) {
        throw new LspError(`LSP provider "${id}" maps extension "${ext}" more than once`, 'LSP_INVALID_PROVIDER')
      }
      pending.set(ext, { provider, languageId })
    }
    for (const ext of pending.keys()) {
      if (this.routes.has(ext)) {
        throw new LspError(`extension "${ext}" is already handled by another LSP provider`, 'LSP_CONFLICT')
      }
    }

    // All checks passed: reserve id and every extension in one lifecycle controller so disposal
    // releases them together.
    const dispose = this.ctx.effect(function* (this: Lsp) {
      this.providerIds.add(id)
      for (const [ext, route] of pending) this.routes.set(ext, route)
      yield () => {
        this.providerIds.delete(id)
        for (const ext of pending.keys()) this.routes.delete(ext)
      }
    }.bind(this), 'lsp.registerProvider()')
    // ctx.effect's disposer returns Promise<void>; our disposer API is synchronous
    // fire-and-forget — discard the (always-resolved) promise.
    return () => void dispose()
  }

  async query(request: LspQueryRequest, signal?: AbortSignal): Promise<LspQueryResult> {
    const { provider, languageId } = this.routeFor(request.filePath)
    return provider.query({ ...request, languageId }, signal)
  }

  async diagnose(request: LspFileRequest, signal?: AbortSignal): Promise<readonly LspDiagnostic[]> {
    const { provider, languageId } = this.routeFor(request.filePath)
    if (provider.diagnose === undefined) throw unsupported(provider, 'diagnostics')
    return provider.diagnose({ ...request, languageId }, signal)
  }

  async rename(request: LspRenameRequest, signal?: AbortSignal): Promise<readonly LspFileEdits[]> {
    const { provider, languageId } = this.routeFor(request.filePath)
    if (provider.rename === undefined) throw unsupported(provider, 'rename')
    return provider.rename({ ...request, languageId }, signal)
  }

  async filesChanged(workspaceRoot: string, changes: readonly LspFileChange[], signal?: AbortSignal): Promise<void> {
    if (changes.length === 0) return
    // Every provider, whatever the extension: a server also reads configuration and manifests.
    const providers = new Set([...this.routes.values()].map(route => route.provider))
    await Promise.all([...providers].map(async (provider) => { await provider.filesChanged?.(workspaceRoot, changes, signal) }))
  }

  /** Select the route for a file, or fail with `LSP_UNAVAILABLE`. */
  private routeFor(filePath: string): Route {
    const route = this.routes.get(finalExtension(filePath))
    if (route === undefined) throw new LspError(`no LSP provider handles "${filePath}"`, 'LSP_UNAVAILABLE')
    return route
  }
}

/** The failure for an optional capability that the selected provider lacks. */
function unsupported(provider: LspProvider, capability: string): LspError {
  return new LspError(`LSP provider "${provider.id}" does not support ${capability}`, 'LSP_UNSUPPORTED_OPERATION')
}

/** Lowercase an extension and ensure it carries a leading dot; `EXTENSION_PATTERN` rejects the rest. */
function normalizeExtension(ext: string): string {
  const lower = ext.toLowerCase()
  return lower.startsWith('.') ? lower : `.${lower}`
}

export default Lsp
