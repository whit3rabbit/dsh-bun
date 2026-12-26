/** Notices the pages and documents an agent writes, for a user who wants to see them at once. @module */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'
import type { ResolvedConfig } from './config.ts'
import type { BrowserSessions } from './sessions.ts'

const WRITERS: ReadonlySet<string> = new Set(['write', 'edit', 'apply_patch'])
const SHOWN = /\.(?:html?|svg|md)$/iu

/**
 * Read which page a finished file tool wrote.
 * @param meta - the tool's result metadata: `path`, or one entry of `diffs` per changed part of a file.
 * @returns the last page written, or undefined.
 */
export function writtenPage(meta: unknown): string | undefined {
  if (typeof meta !== 'object' || meta === null) return undefined
  const { path, diffs } = meta as { path?: unknown; diffs?: unknown }
  const changed = typeof path === 'string' ? [{ path }] : diffs
  if (!Array.isArray(changed)) return undefined
  return changed
    // A deleted file has no new text.
    .flatMap((diff: { path?: unknown; newText?: unknown } | null) => typeof diff?.path === 'string' && diff.newText !== '' ? [diff.path] : [])
    .findLast(name => SHOWN.test(name))
}

/**
 * Report written pages to the people who watch the Session, while the user's setting asks for it.
 * @param ctx - context whose tool results are observed.
 * @param sessions - watchers of each Session.
 * @param config - the live setting.
 */
export function watchWrittenPages(ctx: Context, sessions: BrowserSessions, config: ResolvedConfig): void {
  ctx.on('tools/result', (exec, result) => {
    // A file on another machine has no address the sidebar can open.
    if (!config.openWrittenPages.get() || result.isError || !WRITERS.has(exec.name) || exec.host !== undefined) return
    const page = writtenPage(result.meta)
    if (page !== undefined && exec.agent !== undefined) sessions.wrote(exec.agent.id, page)
  })
}
