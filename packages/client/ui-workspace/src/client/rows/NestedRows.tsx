/** Collapse, limit, and highlight state for the rows nested beneath a Session, shared by the tree and the flat list. */
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { highlightedRow, nestedRows, rowAncestors, type NestedRow } from '../nesting.ts'
import { currentRowSessionId, type SessionNode } from '../tree.ts'
import type { RowTranslate } from './Rows.tsx'
import css from './WorkspaceBrowser.module.css'

/** The persisted collapse choice, owned by the browser's view store. */
export interface CollapsedSessionsProps {
  /** Sessions whose nested rows are hidden. */
  collapsedSessions: ReadonlySet<string>
  /** Persist the collapse choice of some Sessions. */
  setSessionsCollapsed: (sessionIds: readonly SessionId[], collapsed: boolean) => void
}

/** What a list needs to lay out its nested rows. */
interface NestedRowsState {
  /** The row that stands for the viewed Session. */
  readonly currentId: SessionId | undefined
  /** The viewed Session itself when it has a row, even one that a collapsed Session hides. */
  readonly viewedId: SessionId | undefined
  /** Rows of one top-level Session, itself first. */
  readonly rowsOf: (root: SessionNode) => readonly NestedRow[]
  /** Collapse or expand one Session's nested rows. */
  readonly toggleFold: (sessionId: SessionId, folded: boolean) => void
  /** Show every nested row of one Session, or return to the limit. */
  readonly toggleLimit: (sessionId: SessionId) => void
}

/**
 * Lay out nested rows for one list.
 * @param options - list state, its derived top-level rows, and the persisted collapse choice.
 * @param options.viewing - false while a panel covers the conversation, when no row is current.
 * @returns the highlight and the row layout.
 */
export function useNestedRows({ list, nodes, viewing, revealSessionId, collapsedSessions, setSessionsCollapsed }: {
  list: SessionListState
  nodes: readonly SessionNode[]
  viewing: boolean
  revealSessionId: SessionId | undefined
} & CollapsedSessionsProps): NestedRowsState {
  const [unlimited, setUnlimited] = useState<ReadonlySet<string>>(new Set())
  const { currentId, viewedId } = useMemo(() => {
    if (!viewing) return { currentId: undefined, viewedId: undefined }
    const viewed = Object.values(list.byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
    const fallback = currentRowSessionId(list)
    return {
      currentId: highlightedRow(nodes, collapsedSessions, viewed, fallback),
      viewedId: viewed !== undefined && rowAncestors(nodes, viewed) !== undefined ? viewed : fallback,
    }
  }, [collapsedSessions, list, nodes, viewing])
  useEffect(() => {
    if (revealSessionId === undefined) return
    const hiding = rowAncestors(nodes, revealSessionId)?.filter(id => collapsedSessions.has(id)) ?? []
    if (hiding.length > 0) setSessionsCollapsed(hiding, false)
  }, [collapsedSessions, nodes, revealSessionId, setSessionsCollapsed])
  const rowsOf = useCallback((root: SessionNode) => nestedRows(root, {
    collapsed: collapsedSessions, unlimited, keep: new Set([viewedId, revealSessionId]),
  }), [collapsedSessions, revealSessionId, unlimited, viewedId])
  const toggleFold = useCallback((sessionId: SessionId, folded: boolean): void => {
    setSessionsCollapsed([sessionId], folded)
  }, [setSessionsCollapsed])
  const toggleLimit = useCallback((sessionId: SessionId): void => {
    setUnlimited((current) => {
      const next = new Set(current)
      if (!next.delete(sessionId)) next.add(sessionId)
      return next
    })
  }, [])
  return { currentId, viewedId, rowsOf, toggleFold, toggleLimit }
}

/**
 * Key that identifies one line to the row animation.
 * @param row - Session row or Show more button.
 * @returns the line's `data-row-key`.
 */
export function nestedRowKey(row: NestedRow): string {
  return row.kind === 'session' ? `session:${row.node.id}` : `overflow:session:${row.parentId}`
}

/**
 * Indentation of one nested line, on top of its Workspace's.
 * @param depth - levels below the top-level row.
 * @returns the style that sets it, or undefined at the top level.
 */
export function nestedIndent(depth: number): CSSProperties | undefined {
  return depth === 0 ? undefined : { '--dsh-session-indent': `${depth * 12}px` } as CSSProperties
}

/**
 * The button that ends a long run of nested rows.
 * @param props.row - overflow line.
 * @param props.onToggle - show every nested row, or return to the limit.
 * @param props.t - the browser root's locale seat.
 * @returns the button.
 */
export function NestedOverflowButton({ row, onToggle, t }: {
  row: Extract<NestedRow, { kind: 'overflow' }>
  onToggle: (sessionId: SessionId) => void
  t: RowTranslate
}) {
  return (
    <button
      type="button"
      className={css.sessionOverflowButton}
      style={nestedIndent(row.depth)}
      data-row-key={nestedRowKey(row)}
      aria-expanded={row.hiddenCount === 0}
      onClick={() => { onToggle(row.parentId) }}
    >
      {row.hiddenCount === 0 ? t('sessions.collapse') : t('sessions.expand', { n: row.hiddenCount })}
    </button>
  )
}
