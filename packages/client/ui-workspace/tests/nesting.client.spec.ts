import { describe, expect, it } from 'vitest'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { highlightedRow, nestedRows, nestedStatus, orderByFamilyRecency, rowAncestors } from '../src/client/nesting.ts'
import { deriveFlat, type ArchivedFilter, type SessionNode } from '../src/client/tree.ts'

const sid = (id: string) => id as SessionId
const session = (id: string, parentId?: string, origin?: SessionSummary['origin'], updatedAt = 1): SessionSummary => ({
  id: sid(id), title: id, displayTitle: id, running: false, blank: false, updatedAt, retainedBy: {},
  ...(parentId === undefined ? {} : { parentId: sid(parentId) }),
  ...(origin === undefined ? {} : { origin }),
})
const listOf = (items: readonly SessionSummary[]): SessionListState => ({
  ids: items.map(item => item.id), byId: Object.fromEntries(items.map(item => [item.id, item])),
  phase: 'ready', projectionsBySession: {},
})
const noStatus: SessionStatusSnapshot = new Map()

/** Rows as nested `[id, ...children]` text, such as `a(b c(d))`. */
const shape = (nodes: readonly SessionNode[]): string => nodes
  .map(node => node.id + (node.children === undefined ? '' : `(${shape(node.children)})`)).join(' ')
const derive = (items: readonly SessionSummary[], options: {
  pinned?: string[]
  archived?: string[]
  deleting?: string[]
  archivedFilter?: ArchivedFilter
} = {}): SessionNode[] => deriveFlat(listOf(items), items.map(item => item.id), {
  pinnedSessionIds: (options.pinned ?? []).map(sid), archivedSessionIds: (options.archived ?? []).map(sid),
  deletingSessionIds: (options.deleting ?? []).map(sid), archivedFilter: options.archivedFilter ?? 'default',
}, noStatus)
const node = (id: string, overrides: Partial<SessionNode> = {}): SessionNode => ({
  id: sid(id), title: id, blank: false, running: false, runningSubagentCount: 0, completed: false, failed: false,
  pinned: false, archived: false, updatedAt: 1, ...overrides,
})

describe('sessionNester', () => {
  it('nests forks in list order, then subagents newest first, at any depth', () => {
    expect(shape(derive([
      session('a'), session('old', 'a', 'subagent', 1), session('new', 'a', 'subagent', 2),
      session('f2', 'a'), session('f1', 'a'), session('deep', 'f1'), session('b'),
    ]))).toBe('a(f2 f1(deep) new old) b')
  })

  it('keeps pinned forks and rewind children at the top level', () => {
    expect(shape(derive([session('a'), session('pin', 'a'), session('re', 'a', 'rewind')], { pinned: ['pin'] }))).toBe('pin a re')
  })

  it('moves forks of a hidden source to what stands for it', () => {
    const side = [session('a'), session('s', 'a', 'side'), session('f', 's')]
    expect(shape(derive(side))).toBe('a(f)')
    const rewound = [session('a'), session('re', 'a', 'rewind'), session('f', 'a'), session('h', 'a', 'subagent')]
    // Subagents belong to the archived original and are not carried over.
    expect(shape(derive(rewound, { archived: ['a'] }))).toBe('re(f)')
    expect(shape(derive([session('a'), session('f', 'a')], { archived: ['a'] }))).toBe('f')
  })

  it('shows a fork whose subagent source has no row, with its own forks beneath it', () => {
    const items = [session('a'), session('h', 'a', 'subagent'), session('f2', 'f1'), session('f1', 'h')]
    expect(shape(derive(items))).toBe('a(h(f1(f2)))')
    expect(shape(derive(items, { archived: ['a'] }))).toBe('f1(f2)')
    expect(shape(derive(items, { archived: ['a'], archivedFilter: 'show' }))).toBe('a f1(f2)')
    expect(shape(derive(items, { archived: ['a'], archivedFilter: 'only' }))).toBe('a')
  })

  it('hides a subagent being deleted and keeps a fork taken from it', () => {
    const items = [session('a'), session('h', 'a', 'subagent'), session('g', 'h', 'subagent'), session('f', 'h')]
    expect(shape(derive(items))).toBe('a(h(f g))')
    expect(shape(derive(items, { deleting: ['h', 'g'] }))).toBe('a f')
    expect(shape(derive(items, { deleting: ['h', 'g'], archivedFilter: 'show' }))).toBe('a f')
  })

  it('lists every Session once when sources form a loop', () => {
    expect(shape(derive([session('a', 'b'), session('b', 'a'), session('self', 'self')]))).toBe('a(b) self')
  })
})

describe('nestedRows', () => {
  const lines = (root: SessionNode, view: { collapsed?: string[]; unlimited?: string[]; keep?: string[] } = {}): string[] =>
    nestedRows(root, {
      collapsed: new Set(view.collapsed), unlimited: new Set(view.unlimited), keep: new Set(view.keep),
    }).map(row => row.kind === 'session' ? `${row.depth}:${row.node.id}` : `${row.depth}:+${row.hiddenCount}`)
  const many = (overrides: Record<string, Partial<SessionNode>> = {}): SessionNode => node('a', {
    children: Array.from({ length: 8 }, (_, index) => node(`c${index}`, overrides[`c${index}`])),
  })

  it('shows five nested rows plus those that need attention or are viewed', () => {
    expect(lines(many())).toEqual(['0:a', '1:c0', '1:c1', '1:c2', '1:c3', '1:c4', '1:+3'])
    expect(lines(many({ c6: { pendingInteraction: 'question' } }), { keep: ['c7'] }))
      .toEqual(['0:a', '1:c0', '1:c1', '1:c2', '1:c3', '1:c4', '1:c6', '1:c7', '1:+1'])
    expect(lines(many(), { unlimited: ['a'] }).at(-1)).toBe('1:+0')
  })

  it('hides everything below a collapsed row and stops indenting after four levels', () => {
    const chain = ['f', 'e', 'd', 'c', 'b', 'a'].reduce<SessionNode | undefined>(
      (child, id) => node(id, child === undefined ? {} : { children: [child] }), undefined)!
    expect(lines(chain)).toEqual(['0:a', '1:b', '2:c', '3:d', '4:e', '4:f'])
    expect(lines(chain, { collapsed: ['b'] })).toEqual(['0:a', '1:b'])
  })
})

describe('row lookups', () => {
  const tree = [node('a', { children: [node('b', { children: [node('c')] })] }), node('d')]

  it('finds the rows above a Session', () => {
    expect(rowAncestors(tree, sid('c'))).toEqual(['a', 'b'])
    expect(rowAncestors(tree, sid('d'))).toEqual([])
    expect(rowAncestors(tree, sid('x'))).toBeUndefined()
  })

  it('highlights the viewed row, the outermost collapsed row that hides it, or its stand-in', () => {
    expect(highlightedRow(tree, new Set(), sid('c'), sid('a'))).toBe('c')
    expect(highlightedRow(tree, new Set(['a', 'b']), sid('c'), sid('a'))).toBe('a')
    expect(highlightedRow(tree, new Set(), sid('hidden'), sid('d'))).toBe('d')
    expect(highlightedRow(tree, new Set(), undefined, undefined)).toBeUndefined()
  })
})

describe('nestedStatus', () => {
  it('reports hidden requests and results, without archived rows or subagents the row already counts', () => {
    expect(nestedStatus(node('a', { runningSubagentCount: 1, children: [
      node('h', { subagent: true, running: true }),
      node('gone', { archived: true, completed: true }),
      node('f', { children: [node('g', { pendingInteraction: 'approval', completed: true, failed: true })] }),
    ] }))).toEqual({ pendingInteraction: 'approval', running: false, runningSubagentCount: 0, completed: true, failed: true })
    expect(nestedStatus(node('a', { children: [node('f', { running: true })] })).running).toBe(true)
  })
})

describe('orderByFamilyRecency', () => {
  const order = (items: readonly SessionSummary[], pinned: string[] = []): string[] =>
    orderByFamilyRecency(items.map(item => item.id), listOf(items).byId, { pinnedSessionIds: pinned.map(sid), archivedSessionIds: [] })

  it('ranks a source by its latest fork, however deep, but not by a pinned one or a subagent', () => {
    const items = [
      session('a', undefined, undefined, 1), session('b', undefined, undefined, 5),
      session('f', 'a', undefined, 2), session('g', 'f', undefined, 9),
    ]
    expect(order(items)).toEqual(['a', 'f', 'g', 'b'])
    expect(order(items, ['f'])).toEqual(['f', 'g', 'b', 'a'])
    expect(order([session('a', undefined, undefined, 1), session('b', undefined, undefined, 5), session('h', 'a', 'subagent', 9)]))
      .toEqual(['h', 'b', 'a'])
  })

  it('terminates on a source loop', () => {
    expect(order([session('a', 'b', undefined, 1), session('b', 'a', undefined, 2)])).toEqual(['a', 'b'])
  })
})
