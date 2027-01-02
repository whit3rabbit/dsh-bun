/** The documents embedded in a page: where each one is, who answers for it, and how its coordinates relate to the page's. @module */

import { BrowserError } from './error.ts'
import type { BrowserTabs, Tab } from './tabs.ts'

/** One document of a page. Chromium may run an embedded one in a process of its own, with a protocol session of its own. */
export interface PageFrame {
  readonly id: string
  /** Chromium's id of this document load. */
  readonly loaderId: string
  readonly url: string
  /** Address whose owner controls the content; an embedded document without one belongs to its parent. */
  readonly site: string
  /** Session that answers for the document. */
  readonly sessionId: string
  /** Where the document is embedded; undefined for the page itself. */
  readonly within: { readonly frame: PageFrame; readonly owner: number; readonly name: string; readonly processRoot: boolean } | undefined
  /** Whether it can be seen, apart from scrolling. */
  readonly visible: boolean
}

/** A position in CSS pixels. */
export interface Point { readonly x: number; readonly y: number }

/** A rectangle in CSS pixels of the page area. */
export interface Box { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }

/** Where a frame is in the page area. */
export interface FrameArea {
  /** Part of the page area in which the frame can show something. */
  readonly clip: Box
  /** Turn a position that the frame's session reports into one of the page area. */
  readonly toPage: (point: Point) => Point
  /** Turn a position of the page area into one the frame's own scripts use. */
  readonly toFrame: (point: Point) => Point
}

type FrameTree = { frame: { id: string; parentId?: string; loaderId: string; url: string }; childFrames?: FrameTree[] }

type FoundFrame = { id: string; parentId: string | undefined; loaderId: string; url: string; sessionId: string; processRoot: boolean }

/** Embedded documents considered per page. */
const MAX_FRAMES = 30

/** A frame can belong to a busy or stuck process, which must not hold up the rest of the page. */
export const FRAME_ANSWER_MS = 3_000

const same = (point: Point): Point => point

/**
 * List the documents of a page, parents first. Left out are frames of sites the user blocked and frames that do not answer.
 * @param tabs - owner of the tab.
 * @param tab - open tab.
 * @param signal - cancellation.
 * @returns the page itself, then at most {@link MAX_FRAMES} embedded documents.
 */
export async function listFrames(tabs: BrowserTabs, tab: Tab, signal?: AbortSignal): Promise<PageFrame[]> {
  const found = new Map<string, FoundFrame[]>()
  const collect = (tree: FrameTree, sessionId: string, parentId: string | undefined, processRoot: boolean): void => {
    const { id, loaderId, url } = tree.frame
    if (parentId !== undefined) {
      const siblings = found.get(parentId) ?? []
      found.set(parentId, [...siblings, { id, parentId, loaderId, url, sessionId, processRoot }])
    }
    for (const child of tree.childFrames ?? []) collect(child, sessionId, id, false)
  }
  const { frameTree } = await tabs.send(tab, 'Page.getFrameTree', {}, signal) as { frameTree: FrameTree }
  collect(frameTree, tab.sessionId, undefined, true)
  await Promise.all([...tab.frameSessions.values()].map(async ({ sessionId, parentFrameId }) => {
    try {
      const answer = await tabs.sendTo(sessionId, 'Page.getFrameTree', {}, signal, FRAME_ANSWER_MS) as { frameTree: FrameTree }
      collect(answer.frameTree, sessionId, parentFrameId ?? answer.frameTree.frame.parentId, true)
    } catch (error: unknown) {
      skippable(error, signal)
    }
  }))
  const page = mainFrame(tab)
  const frames = [page]
  for (let level = [page]; level.length > 0;) {
    const children = level.flatMap(parent => (found.get(parent.id) ?? []).map(entry => ({ parent, entry })))
      .slice(0, MAX_FRAMES + 1 - frames.length)
    const placed = await Promise.all(children.map(({ parent, entry }) => place(tabs, parent, entry, signal)))
    level = placed.filter(frame => frame !== undefined)
    frames.push(...level)
  }
  return frames
}

/**
 * Describe the page itself as a frame.
 * @param tab - open tab.
 * @returns its main document.
 */
export function mainFrame(tab: Tab): PageFrame {
  const { targetId: id, loaderId, url, sessionId } = tab
  return { id, loaderId, url, site: url, sessionId, within: undefined, visible: true }
}

async function place(tabs: BrowserTabs, parent: PageFrame, found: FoundFrame, signal?: AbortSignal): Promise<PageFrame | undefined> {
  const { id, loaderId, url, sessionId, processRoot } = found
  const site = /^(?:blob:)?https?:/u.test(url) ? url : parent.site
  if (tabs.refusesSite(site)) return undefined
  const ask = (method: string, params: Record<string, unknown>) => tabs.sendTo(parent.sessionId, method, params, signal, FRAME_ANSWER_MS)
  try {
    const { backendNodeId: owner } = await ask('DOM.getFrameOwner', { frameId: id }) as { backendNodeId: number }
    const { object } = await ask('DOM.resolveNode', { backendNodeId: owner }) as { object: { objectId: string } }
    try {
      const { result } = await ask('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: OWNER, returnByValue: true }) as {
        result: { value?: { name: string; shown: boolean } }
      }
      const { name = '', shown = false } = result.value ?? {}
      return { id, loaderId, url, site, sessionId, within: { frame: parent, owner, name, processRoot }, visible: parent.visible && shown }
    } finally {
      ask('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {})
    }
  } catch (error: unknown) {
    skippable(error, signal)
    return undefined
  }
}

/** A frame can go away or stop answering at any time. */
function skippable(error: unknown, signal: AbortSignal | undefined): void {
  signal?.throwIfAborted()
  if (!(error instanceof BrowserError) || (error.code !== 'CDP_FAILED' && error.code !== 'CDP_TIMEOUT')) throw error
}

/**
 * Measure where a frame is now. Chromium reports positions relative to the outermost document of the same process, and
 * takes input for every frame in positions of the page area.
 * @param tabs - owner of the tab.
 * @param tab - open tab.
 * @param frame - a document of the tab.
 * @param signal - cancellation.
 * @returns its visible area and the conversions.
 */
export async function frameArea(tabs: BrowserTabs, tab: Tab, frame: PageFrame, signal?: AbortSignal): Promise<FrameArea> {
  if (frame.within === undefined) {
    return { clip: { left: 0, top: 0, right: tab.viewport.width, bottom: tab.viewport.height }, toPage: same, toFrame: same }
  }
  const { frame: parent, owner, processRoot } = frame.within
  const outer = await frameArea(tabs, tab, parent, signal)
  const { model } = await tabs.sendTo(parent.sessionId, 'DOM.getBoxModel', { backendNodeId: owner }, signal) as { model: { content: number[] } }
  const corners = quadPoints(model.content).map(outer.toPage)
  const [origin, right, , down] = corners as [Point, Point, Point, Point]
  const world = await tabs.sendTo(frame.sessionId, 'Page.createIsolatedWorld', { frameId: frame.id, worldName: WORLD }, signal)
  const { result } = await tabs.sendTo(frame.sessionId, 'Runtime.evaluate', {
    contextId: world.executionContextId, expression: '[innerWidth, innerHeight]', returnByValue: true,
  }, signal) as { result: { value: [number, number] } }
  const [width, height] = result.value
  // One pixel of the frame along each of its axes. A style of the embedding page can scale or turn the frame.
  const across = { x: (right.x - origin.x) / width, y: (right.y - origin.y) / width }
  const along = { x: (down.x - origin.x) / height, y: (down.y - origin.y) / height }
  const scale = across.x * along.y - across.y * along.x
  if (!Number.isFinite(scale) || scale === 0) return { clip: { left: 0, top: 0, right: 0, bottom: 0 }, toPage: same, toFrame: same }
  const toPage = ({ x, y }: Point): Point => ({ x: origin.x + across.x * x + along.x * y, y: origin.y + across.y * x + along.y * y })
  return {
    clip: intersect(boundingBox(corners), outer.clip),
    toPage: processRoot ? toPage : outer.toPage,
    toFrame: ({ x, y }) => {
      const [dx, dy] = [x - origin.x, y - origin.y]
      return { x: (dx * along.y - dy * along.x) / scale, y: (dy * across.x - dx * across.y) / scale }
    },
  }
}

/**
 * Read the corners Chromium reports as a flat list.
 * @param quad - x and y of each corner in turn.
 * @returns the corners.
 */
export function quadPoints(quad: readonly number[]): Point[] {
  return Array.from({ length: quad.length / 2 }, (_, index) => ({ x: quad[index * 2] as number, y: quad[index * 2 + 1] as number }))
}

/**
 * Find the smallest rectangle around some points.
 * @param points - at least one point.
 * @returns the rectangle.
 */
export function boundingBox(points: readonly Point[]): Box {
  const xs = points.map(point => point.x)
  const ys = points.map(point => point.y)
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }
}

/**
 * Find what two rectangles share.
 * @param a - one rectangle.
 * @param b - the other.
 * @returns the shared part, whose size is not positive when there is none.
 */
export function intersect(a: Box, b: Box): Box {
  return {
    left: Math.max(a.left, b.left), right: Math.min(a.right, b.right),
    top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom),
  }
}

/** Scripts of a page cannot change what ours find in this world. */
export const WORLD = 'dsh-browser'

/** Pages use frames of a pixel or less for tracking, which nobody sees. */
const OWNER = `function () {
  return {
    name: (this.title || this.name || '').replace(/\\s+/g, ' ').trim().slice(0, 300),
    shown: this.checkVisibility({ visibilityProperty: true }) && this.clientWidth > 1 && this.clientHeight > 1,
  };
}`
