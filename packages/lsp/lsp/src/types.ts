/**
 * LSP seam vocabulary: the normalized request, provider, and result contracts. Types only — the
 * {@link LspError} taxonomy is runtime and lives in `index.ts`. Positions and ranges are zero-based
 * UTF-16, matching the protocol; the model-facing
 * tool owns the one-based cursor convention. The seam exposes no protocol types, process or document
 * controls, or generic JSON-RPC escape hatch — only the four semantic operations, diagnostics, rename
 * proposals, and the file-change notice that keeps their answers current.
 * @module @deepseek-ai/dsh-lsp/types
 */

import type { LspProviderId } from './brand.ts'

/**
 * The four semantic queries the seam and model expose. A closed union: adding an operation is a
 * compile-enforced change across the seam, providers, and the tool. Symbols and call hierarchy are
 * not operations here; they need different schemas.
 */
export type LspOperation = 'goToDefinition' | 'findReferences' | 'goToImplementation' | 'hover'

/** A zero-based UTF-16 cursor coordinate, matching the LSP wire convention. */
export interface LspPosition {
  /** Zero-based line. */
  readonly line: number
  /** Zero-based UTF-16 code-unit offset within the line. */
  readonly character: number
}

/** A zero-based UTF-16 half-open range `[start, end)`. */
export interface LspRange {
  readonly start: LspPosition
  readonly end: LspPosition
}

/**
 * A caller's normalized query. Every field is required: `workspaceRoot` is caller-supplied,
 * `languageId` comes from the provider registration (not here), and consumers own timeouts and
 * result limits — so no field needs implementation defaulting and there is no `resolve()` step.
 */
export interface LspQueryRequest {
  /** Which semantic query to run. */
  readonly operation: LspOperation
  /** The source file to query (relative to `workspaceRoot` or absolute; the provider canonicalizes). */
  readonly filePath: string
  /** The zero-based UTF-16 cursor position to query at. */
  readonly position: LspPosition
  /** The workspace root the provider resolves against and indexes; required, never defaulted. */
  readonly workspaceRoot: string
}

/**
 * A request as a provider receives it: the caller's {@link LspQueryRequest} plus the `languageId`
 * the seam derived from the provider's extension mapping. The language id only synchronizes the
 * transient document; it does not participate in selection.
 */
export interface LspProviderQuery extends LspQueryRequest {
  /** The LSP language id for `filePath`, from this provider's extension mapping. */
  readonly languageId: string
}

/** One resolved location: a document URI and the range within it. */
export interface LspLocation {
  /** The target document URI (`file:` or otherwise), verbatim from the server. */
  readonly uri: string
  /** The range within the target document. */
  readonly range: LspRange
}

/** Normalized hover content, or `null` for no hover at the position. */
export interface LspHover {
  /** The normalized hover text (markdown or plaintext, provider-joined). */
  readonly contents: string
  /** The range the hover applies to, when the server supplied one. */
  readonly range?: LspRange
}

/**
 * The closed result union. Navigation operations (`goToDefinition`, `findReferences`,
 * `goToImplementation`) normalize to `locations`; `hover` normalizes to content or `null`.
 * Consumers `switch` on `kind` to exhaustiveness so a new arm breaks compilation until handled.
 *
 * The `locations` variant carries `resolvedWorkspaceUri`: the provider's canonical `file:` URI for
 * the request's workspace root. A caller that relativizes location URIs MUST use this, not parse the
 * request's possibly symlinked process path with host-platform rules; the execution platform may
 * differ from the caller's.
 */
export type LspQueryResult =
  | { readonly kind: 'locations'; readonly locations: readonly LspLocation[]; readonly resolvedWorkspaceUri: string }
  | { readonly kind: 'hover'; readonly hover: LspHover | null }

/** A request about one whole source file. */
export interface LspFileRequest {
  /** The source file (relative to `workspaceRoot` or absolute; the provider canonicalizes). */
  readonly filePath: string
  /** The workspace root the provider resolves against and indexes; required, never defaulted. */
  readonly workspaceRoot: string
}

/** A request to rename the symbol at a position. */
export interface LspRenameRequest extends LspFileRequest {
  /** The zero-based UTF-16 cursor position of the symbol. */
  readonly position: LspPosition
  /** The new name, passed to the server verbatim. */
  readonly newName: string
}

/** How serious a diagnostic is, from the protocol's severities 1 to 4. */
export type LspSeverity = 'error' | 'warning' | 'information' | 'hint'

/** One problem the server reports in a file. */
export interface LspDiagnostic {
  /** The affected range. */
  readonly range: LspRange
  /** The severity; a server that omits it reports an `error`. */
  readonly severity: LspSeverity
  /** The server's message, verbatim. */
  readonly message: string
  /** The server's code for this kind of problem, when it has one. */
  readonly code?: string
  /** The tool that found the problem (e.g. `typescript`), when the server names it. */
  readonly source?: string
}

/** One replacement of a range by new text. */
export interface LspTextEdit {
  /** The range to replace; an empty range inserts. */
  readonly range: LspRange
  /** The replacement text. */
  readonly newText: string
}

/** The edits a rename proposes in one file. All ranges refer to the text before any of them applies. */
export interface LspFileEdits {
  /** The document URI, verbatim from the server. It may lie outside the workspace. */
  readonly uri: string
  /** The edits in the server's order. */
  readonly edits: readonly LspTextEdit[]
}

/** A file that changed on disk without the server's knowledge. */
export interface LspFileChange {
  /** The canonical `file:` URI. */
  readonly uri: string
  /** What happened to it. */
  readonly type: 'created' | 'changed' | 'deleted'
}

/**
 * A language-server backend registered on `ctx.lsp`. Each provider owns a stable {@link
 * LspProviderId} and an extension-to-language-id map (lowercase, leading-dot keys).
 * `findReferences` always includes declarations — the provider enforces this internally; callers
 * get no flag.
 */
export interface LspProvider {
  /** Stable provider identity, reserved atomically with the extension mappings. */
  readonly id: LspProviderId
  /** Lowercase leading-dot extension → LSP language id (e.g. `{ '.ts': 'typescript' }`). */
  readonly extensionToLanguage: Readonly<Record<string, string>>
  /**
   * Run one query. The seam has already selected this provider and derived `languageId`.
   * @param request - the resolved provider query (caller request + derived language id).
   * @param signal - optional cancellation; the provider stops its own work when it aborts.
   * @returns the normalized, closed-union result.
   */
  query(request: LspProviderQuery, signal?: AbortSignal): Promise<LspQueryResult>
  /**
   * Report the problems in one file's current text. A provider without this method has no diagnostics.
   * It must never answer with a report about earlier text.
   * @param request - the file and its derived language id.
   * @param signal - optional cancellation; a server may never report, so callers should bound the wait.
   * @returns every reported problem; empty when the server found none.
   */
  diagnose?(request: LspFileRequest & { readonly languageId: string }, signal?: AbortSignal): Promise<readonly LspDiagnostic[]>
  /**
   * Propose the edits that rename a symbol. Nothing is written. A provider without this method cannot rename.
   * @param request - the symbol, the new name, and the derived language id.
   * @param signal - optional cancellation.
   * @returns the edits by file; empty when nothing can be renamed at the position.
   */
  rename?(request: LspRenameRequest & { readonly languageId: string }, signal?: AbortSignal): Promise<readonly LspFileEdits[]>
  /**
   * Tell running servers about files that changed on disk. A provider without this method reads files anew.
   * @param workspaceRoot - the workspace whose servers to tell.
   * @param changes - the files that changed since the last notice.
   * @param signal - optional cancellation.
   */
  filesChanged?(workspaceRoot: string, changes: readonly LspFileChange[], signal?: AbortSignal): Promise<void>
  /**
   * Observe the end of server processes, after which the next request starts a new one. A new server can answer
   * "nothing found" while it still loads the project, so a caller that knows a workspace as loaded must forget that.
   * The listener runs when an idle server is stopped, and at the latest before a request answered by a replacement
   * settles; check again after a request whose answer must come from a loaded server. It is not called when the
   * provider itself is disposed. A provider without this method does not report its processes.
   * @param listener - receives each `workspaceRoot` spelling that requests used for the ended server; must not throw.
   * @returns a disposer that removes the listener.
   */
  onServerEnd?(listener: (workspaceRoots: readonly string[]) => void): () => void
}

/**
 * The LSP capability seam (`ctx.lsp`). Owns provider registration/selection and normalized query
 * execution, diagnostics, and rename proposals; exposes no protocol escape hatch.
 */
export interface LspService {
  /**
   * Register a provider, atomically reserving its id and every normalized extension. Any conflict
   * or invalid input publishes nothing and throws `LspError`; the returned disposer releases all
   * reservations. Disposed with the calling fiber.
   * @param provider - the backend to register.
   * @returns a synchronous disposer releasing the id and all extension reservations.
   */
  registerProvider(provider: LspProvider): () => void
  /**
   * Select a provider by the file's extension and run one query. Selection is per-query and
   * order-independent; no match throws `LspError` `LSP_UNAVAILABLE`.
   * @param request - the normalized query.
   * @param signal - optional cancellation forwarded to the selected provider.
   * @returns the normalized, closed-union result.
   */
  query(request: LspQueryRequest, signal?: AbortSignal): Promise<LspQueryResult>
  /**
   * Report the problems in one file. No match throws `LspError` `LSP_UNAVAILABLE`, and a provider
   * without diagnostics `LSP_UNSUPPORTED_OPERATION`.
   * @param request - the file to check.
   * @param signal - optional cancellation forwarded to the provider.
   * @returns every reported problem; empty when the server found none.
   */
  diagnose(request: LspFileRequest, signal?: AbortSignal): Promise<readonly LspDiagnostic[]>
  /**
   * Propose the edits that rename a symbol, without writing them. No match throws `LspError`
   * `LSP_UNAVAILABLE`, and a provider without rename `LSP_UNSUPPORTED_OPERATION`.
   * @param request - the symbol and its new name.
   * @param signal - optional cancellation forwarded to the provider.
   * @returns the edits by file; empty when nothing can be renamed at the position.
   */
  rename(request: LspRenameRequest, signal?: AbortSignal): Promise<readonly LspFileEdits[]>
  /**
   * Tell every provider about files that changed on disk. Servers keep what they have read, so without
   * this a later answer can describe old text. Await it before the query that has to see the change.
   * @param workspaceRoot - the workspace the files belong to.
   * @param changes - the files that changed since the last notice.
   * @param signal - optional cancellation forwarded to the providers.
   */
  filesChanged(workspaceRoot: string, changes: readonly LspFileChange[], signal?: AbortSignal): Promise<void>
}
