# LSP 导航

[English](lsp.md) | 中文

LSP seam 是一个[能力 seam](../glossary.zh.md#capability-seam)：它在单一 `ctx.lsp` 服务上公开语义代码导航，并拆分到多个包：Service Definition（[dsh-lsp](../../packages/lsp/lsp)，`ctx.lsp` + 提供方注册表）、通用 Service Provider（[dsh-lsp-stdio](../../packages/lsp/lsp-stdio)，经过配置的 stdio 语言服务器宿主）和 Consumer（[dsh-tool-lsp](../../packages/lsp/tool-lsp)，即 `lsp` 工具 schema）。LSP 是**一项可选能力**，不属于 agent loop（智能体循环）主干，因此其词汇定义在此而非 [core.md](core.zh.md) 中。更换提供方不会改变模型请求导航的方式。

源文件：[`packages/lsp/lsp/src/types.ts`](../../packages/lsp/lsp/src/types.ts)

## 操作与坐标

seam 的 `query` 与模型恰好公开 4 项语义查询；该联合是闭合的，因此新增一项查询会通过编译强制要求同步修改 seam、提供方和工具。位置与范围采用从零开始的 UTF-16 坐标，与协议一致；面向模型的工具采用从 1 开始的光标约定，并在输入和输出时进行转换。

```ts type-equiv
/**
 * The four semantic queries the seam and model expose. A closed union: adding an operation is a
 * compile-enforced change across the seam, providers, and the tool. Symbols and call hierarchy are
 * not operations here; they need different schemas.
 */
type LspOperation = 'goToDefinition' | 'findReferences' | 'goToImplementation' | 'hover'
```

```ts type-equiv
/** A zero-based UTF-16 cursor coordinate, matching the LSP wire convention. */
interface LspPosition {
  /** Zero-based line. */
  readonly line: number
  /** Zero-based UTF-16 code-unit offset within the line. */
  readonly character: number
}
```

```ts type-equiv
/** A zero-based UTF-16 half-open range `[start, end)`. */
interface LspRange {
  readonly start: LspPosition
  readonly end: LspPosition
}
```

## 请求

每个字段都是必填项：`workspaceRoot` 由调用方提供，`languageId` 来自提供方注册而非请求，超时与结果上限由消费方决定。因此没有字段需要由实现提供默认值，也不存在 `resolve()` 步骤。提供方收到调用方请求和派生的 `languageId`；后者只用于同步瞬态文档，从不参与选择。

```ts type-equiv
/**
 * A caller's normalized query. Every field is required: `workspaceRoot` is caller-supplied,
 * `languageId` comes from the provider registration (not here), and consumers own timeouts and
 * result limits — so no field needs implementation defaulting and there is no `resolve()` step.
 */
interface LspQueryRequest {
  /** Which semantic query to run. */
  readonly operation: LspOperation
  /** The source file to query (relative to `workspaceRoot` or absolute; the provider canonicalizes). */
  readonly filePath: string
  /** The zero-based UTF-16 cursor position to query at. */
  readonly position: LspPosition
  /** The workspace root the provider resolves against and indexes; required, never defaulted. */
  readonly workspaceRoot: string
}
```

```ts type-equiv
/**
 * A request as a provider receives it: the caller's {@link LspQueryRequest} plus the `languageId`
 * the seam derived from the provider's extension mapping. The language id only synchronizes the
 * transient document; it does not participate in selection.
 */
interface LspProviderQuery extends LspQueryRequest {
  /** The LSP language id for `filePath`, from this provider's extension mapping. */
  readonly languageId: string
}
```

## 结果

这是一个闭合的可辨识联合：导航操作规范化为 `locations`，`hover` 规范化为内容或 `null`。消费方使用 `switch` 对 `kind` 做穷尽处理，因此新增分支会使编译失败，直到完成处理。`findReferences` 始终包含声明；提供方在内部强制保证这一点，因此调用方没有对应 flag。`locations` 变体携带 `resolvedWorkspaceUri`，即提供方的规范工作区 `file:` URI。调用方相对化位置 URI 时应使用这一坐标，而不是对可能经过符号链接的请求根目录应用宿主平台路径规则。

```ts type-equiv
/** One resolved location: a document URI and the range within it. */
interface LspLocation {
  /** The target document URI (`file:` or otherwise), verbatim from the server. */
  readonly uri: string
  /** The range within the target document. */
  readonly range: LspRange
}
```

```ts type-equiv
/** Normalized hover content, or `null` for no hover at the position. */
interface LspHover {
  /** The normalized hover text (markdown or plaintext, provider-joined). */
  readonly contents: string
  /** The range the hover applies to, when the server supplied one. */
  readonly range?: LspRange
}
```

```ts type-equiv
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
type LspQueryResult =
  | { readonly kind: 'locations'; readonly locations: readonly LspLocation[]; readonly resolvedWorkspaceUri: string }
  | { readonly kind: 'hover'; readonly hover: LspHover | null }
```

## 诊断、重命名与文件变更

服务另有三个方法补充查询。内置工具都不使用它们：`lsp` 工具仍只有四种操作；提供检查或重命名的插件自行负责其 schema、预览、权限与写入。

- **`diagnose`** 报告一个文件当前文本中的问题。提供方绝不会用关于旧文本的报告作答；如果服务器不发送报告，调用会一直等待，因此调用方须用 signal 限制等待时间。
- **`rename`** 提出文本编辑，不写入任何内容。编辑可能涉及工作区之外的文件，因此调用方要检查每个 URI。如果提案还会创建、重命名或删除文件，则调用失败。
- **`filesChanged`** 告诉运行中的服务器哪些文件在磁盘上发生了变化。服务器会保留已读取的内容，因此缺少该通知时，回答可能描述旧文本。变更由调用方查找；该 seam 不监视任何文件。

对提供方而言，三者都是可选的。所选提供方缺少 `diagnose` 或 `rename` 时，调用以 `LSP_UNSUPPORTED_OPERATION` 失败。

```ts type-equiv
/** A request about one whole source file. */
interface LspFileRequest {
  /** The source file (relative to `workspaceRoot` or absolute; the provider canonicalizes). */
  readonly filePath: string
  /** The workspace root the provider resolves against and indexes; required, never defaulted. */
  readonly workspaceRoot: string
}
```

```ts type-equiv
/** A request to rename the symbol at a position. */
interface LspRenameRequest extends LspFileRequest {
  /** The zero-based UTF-16 cursor position of the symbol. */
  readonly position: LspPosition
  /** The new name, passed to the server verbatim. */
  readonly newName: string
}
```

```ts type-equiv
/** How serious a diagnostic is, from the protocol's severities 1 to 4. */
type LspSeverity = 'error' | 'warning' | 'information' | 'hint'
```

```ts type-equiv
/** One problem the server reports in a file. */
interface LspDiagnostic {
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
```

```ts type-equiv
/** One replacement of a range by new text. */
interface LspTextEdit {
  /** The range to replace; an empty range inserts. */
  readonly range: LspRange
  /** The replacement text. */
  readonly newText: string
}
```

```ts type-equiv
/** The edits a rename proposes in one file. All ranges refer to the text before any of them applies. */
interface LspFileEdits {
  /** The document URI, verbatim from the server. It may lie outside the workspace. */
  readonly uri: string
  /** The edits in the server's order. */
  readonly edits: readonly LspTextEdit[]
}
```

```ts type-equiv
/** A file that changed on disk without the server's knowledge. */
interface LspFileChange {
  /** The canonical `file:` URI. */
  readonly uri: string
  /** What happened to it. */
  readonly type: 'created' | 'changed' | 'deleted'
}
```

## 提供方与服务

每个提供方拥有一个稳定的品牌化 `id`，以及一份互斥的、小写且以点开头的扩展名映射。`registerProvider` 会原子预留 id 和每个扩展名：注册无效或冲突时不发布任何内容；其 disposer 会释放所有保留项。每次查询独立选择提供方，且选择与顺序无关；没有匹配项时抛出 `LspError` `LSP_UNAVAILABLE`。该 seam 不公开协议类型、进程或文档控制，也不提供通用 JSON-RPC 逃生口。

```ts type-equiv
/**
 * A language-server backend registered on `ctx.lsp`. Each provider owns a stable {@link
 * LspProviderId} and an extension-to-language-id map (lowercase, leading-dot keys).
 * `findReferences` always includes declarations — the provider enforces this internally; callers
 * get no flag.
 */
interface LspProvider {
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
```

```ts type-equiv
/**
 * The LSP capability seam (`ctx.lsp`). Owns provider registration/selection and normalized query
 * execution, diagnostics, and rename proposals; exposes no protocol escape hatch.
 */
interface LspService {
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
```

`LspProviderId` 是该 seam 的品牌化 id（来自 [dsh-brand](../../packages/util/brand) 的 `Branded<'LspProviderId'>`）；`LspError` 扩展 `HarnessError`，提供[失败](#failures)一节列出的稳定错误码，调用方应按错误码路由，而不是解析 `message`。

<a id="failures"></a>
## 失败

`lsp` 工具调用的每个预期失败都是 `HarnessError`，工具结果会把它的 `name` 和 `code` 保留在 `error.info` 中。`LspError` 把 `name` 设为 `LspError`；由于提供方和消费方会添加错误码，它的 `code` 保持开放，消费方须容忍未知错误码。无效的工具参数以 `ToolArgsError` `INVALID_ARGS` 失败，调用方取消以 `AbortError` 失败。工作区与源文件读取保留文件系统提供方的 `FsError` 错误码，例如 `FS_NOT_FOUND`、`FS_NOT_REGULAR_FILE` 或 `FS_NOT_TEXT`，并在其消息前加上 LSP 操作对象；stdio 提供方对非目录工作区使用 `FS_NOT_DIRECTORY`，对超过 `maxDocumentBytes` 的源文件使用 `FS_TOO_LARGE`。如果带错误码的查询失败后服务器拆除也失败，错误保留查询失败的 `name` 和 `code`，并把拆除失败追加到消息中；不带错误码的查询失败（例如取消）与拆除失败一起以 `AggregateError` 呈现，不带 `error.info`。

| 错误码 | 抛出方 | 含义 | 消费方操作 |
|---|---|---|---|
| `LSP_INVALID_PROVIDER` | Seam | 注册的 id 或语言 id 为空、没有扩展名，或扩展名无效 | 修正注册 |
| `LSP_CONFLICT` | Seam | 提供方 id 或某个扩展名已被注册 | 移除重复注册 |
| `LSP_UNAVAILABLE` | Seam | 没有提供方处理该文件扩展名 | 查询受支持的文件，或添加提供方 |
| `LSP_WORKSPACE_REQUIRED` | `lsp` 工具 | 调用没有 Agent Session 工作区 | 从 Agent Session 调用该工具 |
| `LSP_DISPOSED` | 提供方 | 提供方或其服务器实例已被释放 | 在提供方重新挂载后重试 |
| `LSP_UNSUPPORTED_OPERATION` | Seam 或提供方 | 提供方或服务器不支持该操作或临时打开／关闭同步，或者重命名需要文件操作 | 选择其他操作或服务器 |
| `LSP_MALFORMED_RESPONSE` | 提供方 | 服务器的 `initialize` 或查询结果违反协议 | 报告服务器缺陷 |
| `LSP_FILE_OUTSIDE_WORKSPACE` | stdio 提供方 | 源文件解析到规范工作区之外 | 查询工作区内的文件 |
| `LSP_UNSUPPORTED_ENCODING` | stdio 提供方 | 服务器协商了 UTF-16 以外的位置编码 | 使用支持 UTF-16 的服务器 |
| `LSP_SPAWN_FAILED` | stdio 提供方 | 子进程提供方未能启动或运行服务器；提供方的 `HarnessError` 则保留其自身的 `name` 和 `code` | 修正服务器命令或安装 |
| `LSP_SERVER_EXITED` | stdio 提供方 | 服务器已退出或关闭了 stdin；进程退出时消息携带保留的 stderr 尾部 | 稍后重试；反复出现时检查 stderr 尾部 |
| `LSP_PROTOCOL_ERROR` | stdio 提供方 | 服务器输出破坏了基础协议分帧或 JSON | 报告服务器缺陷 |
| `LSP_MESSAGE_TOO_LARGE` | stdio 提供方 | 某条服务器消息超过 `maxMessageBytes` | 缩小查询范围或调大 `maxMessageBytes` |
| `LSP_SERVER_ERROR` | stdio 提供方 | 服务器以 JSON-RPC 错误应答；消息携带其数字错误码与文本 | 按服务器消息处理 |

传输失败（`LSP_SPAWN_FAILED`、`LSP_SERVER_EXITED`、`LSP_PROTOCOL_ERROR` 或 `LSP_MESSAGE_TOO_LARGE`）后，如果失败的进程干净地完成拆除，stdio 提供方会在新进程上把该请求重试一次。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxlsp--lspservice"></a>

### `ctx.lsp` — `LspService`

The LSP capability seam (`ctx.lsp`). Owns provider registration/selection and normalized query execution, diagnostics, and rename proposals; exposes no protocol escape hatch.

```ts cordis-catalog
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
```

Source: [`packages/lsp/lsp/src/types.ts`](../../packages/lsp/lsp/src/types.ts)
<!-- END GENERATED cordis-surface -->
