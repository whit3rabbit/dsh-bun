/**
 * Places Sessions beneath the Session they came from: subagents under their creator, and ordinary
 * forks under their source. Kept apart from the list derivation, which owns membership and order.
 */
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionNode, SessionRowState } from './tree.ts'

/** Nested rows shown under one Session before its Show more button. */
const NESTED_ROWS_BASE = 5
/** Deepest indentation step; deeper rows keep it so that a narrow sidebar still has room for titles. */
const NESTED_DEPTH_MAX = 4

/** Collapse and Show more state of the nested rows. */
interface NestedRowsView {
  /** Sessions whose nested rows are hidden. */
  readonly collapsed: ReadonlySet<string>
  /** Sessions whose nested rows are shown without a limit. */
  readonly unlimited: ReadonlySet<string>
  /** Rows that stay visible beyond the limit, such as the viewed Session. */
  readonly keep: ReadonlySet<string | undefined>
}

/** One rendered line: a Session row, or the Show more button that ends its parent's nested rows. */
export type NestedRow =
  | { readonly kind: 'session'; readonly node: SessionNode; readonly depth: number; readonly folded: boolean }
  | { readonly kind: 'overflow'; readonly parentId: SessionId; readonly depth: number; readonly hiddenCount: number }

/** Replacement created by rewinding each Session, which is archived in the same step. */
function rewindReplacements(list: SessionListState): ReadonlyMap<SessionId, SessionId> {
  const replacements = new Map<SessionId, SessionId>()
  for (const id of list.ids) {
    const session = list.byId[id]
    if (session?.origin === 'rewind' && session.parentId !== undefined) replacements.set(session.parentId, id)
  }
  return replacements
}

/** Subagents by creator, newest first. */
function subagentsByCreator(list: SessionListState): ReadonlyMap<SessionId, readonly SessionSummary[]> {
  const byCreator = new Map<SessionId, SessionSummary[]>()
  for (const id of list.ids) {
    const session = list.byId[id]
    if (session?.origin !== 'subagent' || session.parentId === undefined) continue
    const siblings = byCreator.get(session.parentId)
    if (siblings === undefined) byCreator.set(session.parentId, [session])
    else siblings.push(session)
  }
  for (const siblings of byCreator.values()) {
    siblings.sort((left, right) => right.updatedAt - left.updatedAt || (left.id < right.id ? -1 : 1))
  }
  return byCreator
}

/**
 * Nest the ordered members of one section.
 * @param list - Session list that holds the subagents, which are no section members themselves.
 * @param rowState - pin, archive and deletion sets plus the archived filter.
 * @param project - builds one row without its nested rows.
 * @returns a function that turns the ordered visible members of one section into its top-level rows.
 *   A member whose source is not shown in the same section, and a pinned member, stays at the top level.
 */
export function sessionNester(
  list: SessionListState,
  rowState: SessionRowState,
  project: (session: SessionSummary) => SessionNode,
): (members: readonly SessionSummary[]) => SessionNode[] {
  const archived = new Set(rowState.archivedSessionIds)
  const pinned = new Set(rowState.pinnedSessionIds)
  const deleting = new Set(rowState.deletingSessionIds)
  const replacements = rewindReplacements(list)
  const subagents = subagentsByCreator(list)

  /** The Session a fork is shown under: its source, or what now stands for a hidden source. */
  const forkHost = (fork: SessionSummary, shown: ReadonlySet<SessionId>): SessionId | undefined => {
    if (fork.origin !== undefined || (pinned.has(fork.id) && !archived.has(fork.id))) return undefined
    const seen = new Set<SessionId>([fork.id])
    let id = fork.parentId
    while (id !== undefined && !seen.has(id)) {
      seen.add(id)
      const source = list.byId[id]
      // A subagent row is placed by its own creator, so whether it is shown is known only while nesting.
      if (shown.has(id) || source?.origin === 'subagent') return id
      id = source?.origin === 'side' ? source.parentId : replacements.get(id)
    }
    return undefined
  }

  return (members) => {
    const shown = new Set(members.map(member => member.id))
    const forks = new Map<SessionId, SessionSummary[]>()
    const hosts = new Map<SessionId, SessionId>()
    for (const member of members) {
      const host = forkHost(member, shown)
      if (host === undefined) continue
      hosts.set(member.id, host)
      const siblings = forks.get(host)
      if (siblings === undefined) forks.set(host, [member])
      else siblings.push(member)
    }
    const placed = new Set<SessionId>()
    const build = (session: SessionSummary): SessionNode => {
      placed.add(session.id)
      const children: SessionNode[] = []
      const helpers = archived.has(session.id)
        ? []
        : (subagents.get(session.id) ?? []).filter(child =>
          !deleting.has(child.id) && (rowState.archivedFilter === 'show' || !archived.has(child.id)))
      for (const child of [...forks.get(session.id) ?? [], ...helpers]) {
        if (!placed.has(child.id)) children.push(build(child))
      }
      const node = project(session)
      return children.length === 0 ? node : { ...node, children }
    }
    const roots = new Map(members.filter(member => !hosts.has(member.id)).map(member => [member.id, build(member)]))
    // What no root reached hangs below a subagent without a row, or below a source loop. The former go
    // first, so that their own forks stay beneath them.
    const unreached = (member: SessionSummary): boolean => !placed.has(member.id)
    for (const member of members) {
      const host = hosts.get(member.id)
      if (unreached(member) && host !== undefined && !shown.has(host)) roots.set(member.id, build(member))
    }
    for (const member of members) if (unreached(member)) roots.set(member.id, build(member))
    return members.flatMap(member => roots.get(member.id) ?? [])
  }
}

/**
 * Test a row and everything nested beneath it.
 * @param node - row to start from.
 * @param test - predicate for one row.
 * @returns whether any of these rows passes.
 */
export function familySome(node: SessionNode, test: (node: SessionNode) => boolean): boolean {
  return test(node) || (node.children?.some(child => familySome(child, test)) ?? false)
}

/**
 * Find the rows above a nested row.
 * @param nodes - top-level rows.
 * @param id - Session to find.
 * @returns the ids from the top-level row down to the Session's parent, or undefined when it has no row.
 */
export function rowAncestors(nodes: readonly SessionNode[], id: SessionId): readonly SessionId[] | undefined {
  for (const node of nodes) {
    if (node.id === id) return []
    const below = rowAncestors(node.children ?? [], id)
    if (below !== undefined) return [node.id, ...below]
  }
  return undefined
}

/**
 * Whether a row asks for the user's attention or is working, itself or through a running subagent.
 * @param node - row to test, without its nested rows.
 * @returns true for a pending request, live activity, or an unread completion.
 */
export function hasAttention(node: SessionNode): boolean {
  return node.running || node.runningSubagentCount > 0 || node.pendingInteraction !== undefined || node.completed
}

/**
 * Lay out one top-level row and its nested rows in reading order.
 * @param root - top-level row.
 * @param view - collapse and Show more state.
 * @returns the rows to render, each with its depth below the top level.
 */
export function nestedRows(root: SessionNode, view: NestedRowsView): NestedRow[] {
  const rows: NestedRow[] = []
  const visit = (node: SessionNode, depth: number): void => {
    const children = node.children ?? []
    const folded = children.length > 0 && view.collapsed.has(node.id)
    rows.push({ kind: 'session', node, depth, folded })
    if (folded) return
    const below = Math.min(depth + 1, NESTED_DEPTH_MAX)
    const limited = children.filter((child, index) => index < NESTED_ROWS_BASE
      || familySome(child, item => hasAttention(item) || view.keep.has(item.id)))
    const shown = view.unlimited.has(node.id) ? children : limited
    for (const child of shown) visit(child, below)
    if (limited.length < children.length) {
      rows.push({ kind: 'overflow', parentId: node.id, depth: below, hiddenCount: children.length - shown.length })
    }
  }
  visit(root, 0)
  return rows
}

/**
 * Choose the row to highlight for the viewed Session.
 * @param nodes - top-level rows, with nested rows whether collapsed or not.
 * @param collapsed - Sessions whose nested rows are hidden.
 * @param viewed - Session in the main view.
 * @param fallback - row that stands for the viewed Session when it has none.
 * @returns the viewed Session's row, or the collapsed row that hides it.
 */
export function highlightedRow(
  nodes: readonly SessionNode[],
  collapsed: ReadonlySet<string>,
  viewed: SessionId | undefined,
  fallback: SessionId | undefined,
): SessionId | undefined {
  for (const id of [viewed, fallback]) {
    const ancestors = id === undefined ? undefined : rowAncestors(nodes, id)
    if (ancestors !== undefined) return ancestors.find(ancestor => collapsed.has(ancestor)) ?? id
  }
  return fallback
}

/**
 * Combine what the hidden rows of a collapsed Session would show.
 * @param node - collapsed row.
 * @returns the status facts of its nested rows; a pending request comes from the first row that has one.
 */
export function nestedStatus(
  node: SessionNode,
): Pick<SessionNode, 'pendingInteraction' | 'running' | 'runningSubagentCount' | 'completed' | 'failed'> {
  const hidden: SessionNode[] = []
  const collect = (children: readonly SessionNode[]): void => {
    for (const child of children) {
      if (!child.archived) hidden.push(child)
      collect(child.children ?? [])
    }
  }
  collect(node.children ?? [])
  const pendingInteraction = hidden.find(child => child.pendingInteraction !== undefined)?.pendingInteraction
  return {
    // The row itself already counts its running direct subagents.
    running: hidden.some(child => child.running && !(child.subagent === true && node.runningSubagentCount > 0)),
    runningSubagentCount: 0,
    completed: hidden.some(child => child.completed),
    failed: hidden.some(child => child.completed && child.failed),
    ...(pendingInteraction === undefined ? {} : { pendingInteraction }),
  }
}

/**
 * Order members by recency, where a source counts as recent as the latest fork shown beneath it, so
 * that work in a fork does not leave its source, and with it the fork, far down the list.
 * @param memberIds - authoritative account membership.
 * @param summaries - current Session summaries; members without a summary are omitted until it arrives.
 * @param rowState - pinned and archived forks do not raise their source.
 * @returns known members, most recent family first, with Session identity as the tie-break.
 */
export function orderByFamilyRecency(
  memberIds: readonly SessionId[],
  summaries: SessionListState['byId'],
  rowState: Pick<SessionRowState, 'pinnedSessionIds' | 'archivedSessionIds'>,
): SessionId[] {
  const apart = new Set([...rowState.pinnedSessionIds, ...rowState.archivedSessionIds])
  const members = memberIds.flatMap(id => summaries[id] ?? [])
  const rank = new Map(members.map(member => [member.id, member.updatedAt]))
  for (const member of members) {
    const seen = new Set<SessionId>()
    let fork: SessionSummary | undefined = member
    while (fork?.origin === undefined && fork?.parentId !== undefined && !apart.has(fork.id) && !seen.has(fork.id)) {
      seen.add(fork.id)
      const known = rank.get(fork.parentId)
      if (known !== undefined && known < member.updatedAt) rank.set(fork.parentId, member.updatedAt)
      fork = summaries[fork.parentId]
    }
  }
  const rankOf = (member: SessionSummary): number => rank.get(member.id) ?? member.updatedAt
  return members
    .sort((left, right) => rankOf(right) - rankOf(left) || (left.id < right.id ? -1 : 1))
    .map(member => member.id)
}
