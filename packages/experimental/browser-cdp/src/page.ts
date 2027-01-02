/** What a caller can do with one page: read it, point at it, type into it, run a script in it. @module */

import { setTimeout as sleep } from 'node:timers/promises'
import { BrowserError, pageTextError } from './error.ts'
import { boundingBox, FRAME_ANSWER_MS, frameArea, intersect, listFrames, mainFrame, quadPoints, WORLD, type Box, type PageFrame, type Point } from './frames.ts'
import { keyStrokes, modifierBits, type KeyModifier, type KeyStroke } from './keys.ts'
import type { BrowserTabs, Tab, Viewport } from './tabs.ts'
import type { BrowserElementView } from './types.ts'

/** One element of a page as a caller sees it. */
export interface PageElement {
  /** Handle for later calls. It stays valid until its document is replaced. */
  readonly ref?: string
  readonly role: string
  readonly name: string
  /** Current value and states such as `checked` or `disabled`. */
  readonly state: readonly string[]
  /** Distance from the root of the reading. */
  readonly depth: number
  /** Address of the embedded document it is in. */
  readonly frame?: string
}

/** How much of a page to read. */
export interface ReadOptions {
  /** Only elements a user can operate, or everything with a role or text. */
  readonly filter: 'interactive' | 'all'
  /** Deepest level included. */
  readonly depth: number
  /** Read only below this element. */
  readonly ref?: string | undefined
}

/** How to look for elements. */
export interface FindOptions {
  readonly query: string
  readonly by: 'text' | 'role' | 'css'
  readonly limit: number
}

/** A position in CSS pixels, or the element whose center is meant. */
export type PageTarget = { readonly x: number; readonly y: number } | { readonly ref: string }

/** A state of the page to wait for. */
export interface WaitOptions {
  /** Text, matched like a user sees it, or a CSS selector. */
  readonly query: string
  readonly by: 'text' | 'css'
  readonly state: 'visible' | 'gone'
  readonly timeoutMs: number
}

/** One pointer action. */
export interface PointerAction {
  readonly action: 'click' | 'double_click' | 'triple_click' | 'right_click' | 'hover' | 'mousedown' | 'mouseup'
  readonly target: PageTarget
  readonly modifiers?: readonly KeyModifier[] | undefined
}

type AXValue = { value?: unknown }

type ScriptResult = { type: string; subtype?: string; value?: unknown; description?: string; objectId?: string }

type ScriptException = { text: string; exception?: { description?: string; value?: unknown } }

type AXNode = {
  nodeId: string
  ignored: boolean
  role?: AXValue
  name?: AXValue
  value?: AXValue
  properties?: { name: string; value: AXValue }[]
  childIds?: string[]
  parentId?: string
  backendDOMNodeId?: number
}

const INTERACTIVE_ROLES = new Set([
  'button', 'checkbox', 'combobox', 'link', 'listbox', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'searchbox',
  'slider', 'spinbutton', 'switch', 'tab', 'textbox', 'treeitem', 'DisclosureTriangle', 'ColorWell', 'Date', 'DateTime', 'InputTime',
])

/** Nodes that repeat their parent's text or only group others. */
const NOISE_ROLES = new Set(['InlineTextBox', 'LineBreak', 'ListMarker'])
const PLAIN_ROLES = new Set(['none', 'generic', 'presentation'])

const STATES = new Set(['checked', 'pressed', 'selected', 'expanded', 'disabled', 'required', 'readonly', 'invalid', 'focused', 'level'])

const VIEWPORT_LIMITS = { minWidth: 320, minHeight: 240, maxWidth: 3_840, maxHeight: 2_160 } as const

const WHEEL_STEP = 100

/** How long a cover may take to move away, such as the end of an animation. */
const COVER_GRACE_MS = 250

/** Points tried on one element. A link over many lines has a box for each of them. */
const MAX_HIT_POINTS = 25

const WAIT_INTERVAL_MS = 200

/** A page that does not answer for this long is running a script. */
const BUSY_AFTER_MS = 250

/** Elements longer than this are cut; a page controls every name and value. */
const MAX_LABEL = 300

/**
 * Measurements of an element in a frame of another process, at most. The page around it scrolls only after the command
 * was answered, and input follows once that is drawn, so a position counts when two measurements agree.
 */
const MEASURE_ATTEMPTS = 10

/** An element and the document it was found in. */
interface KnownNode {
  readonly node: number
  readonly frameId: string
  readonly loaderId: string
}

/** Refs of one page. Numbers are never reused, so an old ref cannot come to mean another element. */
class RefTable {
  private next = 0
  private loaderId = ''
  private readonly nodes = new Map<string, KnownNode>()
  private readonly refs = new Map<string, string>()

  private sync(tab: Tab): void {
    if (this.loaderId === tab.loaderId) return
    this.loaderId = tab.loaderId
    this.nodes.clear()
    this.refs.clear()
  }

  assign(tab: Tab, { id: frameId, loaderId }: PageFrame, node: number): string {
    this.sync(tab)
    // Each process numbers its own nodes.
    const key = `${frameId} ${loaderId} ${node}`
    let ref = this.refs.get(key)
    if (ref === undefined) {
      ref = `e${++this.next}`
      this.refs.set(key, ref)
      this.nodes.set(ref, { node, frameId, loaderId })
    }
    return ref
  }

  resolve(tab: Tab, ref: string): KnownNode {
    this.sync(tab)
    const node = this.nodes.get(ref)
    if (node === undefined) throw staleRef(ref)
    return node
  }

  /** Forget embedded documents that are gone, because a page can replace them without end. */
  keep(frames: readonly PageFrame[]): void {
    const alive = new Set(frames.map(({ id, loaderId }) => `${id} ${loaderId}`))
    for (const [key, ref] of this.refs) {
      const { frameId, loaderId } = this.nodes.get(ref) as KnownNode
      if (loaderId === this.loaderId || alive.has(`${frameId} ${loaderId}`)) continue
      this.refs.delete(key)
      this.nodes.delete(ref)
    }
  }
}

function staleRef(ref: string, cause?: unknown): BrowserError {
  return new BrowserError(`The element ${ref} is no longer on the page. Read the page again and use a new ref.`, 'REF_STALE', { cause })
}

/** Operations on the pages of one browser. The caller runs them one at a time. */
export class PageActions {
  private readonly tables = new WeakMap<Tab, RefTable>()
  private readonly held = new WeakSet<Tab>()

  /** @param tabs - owner of the tabs passed to every method. */
  constructor(private readonly tabs: BrowserTabs) {}

  /**
   * Read the page's accessibility tree.
   * @param tab - open tab.
   * @param options - filter, depth, and starting element.
   * @param signal - cancellation.
   * @returns elements in document order.
   */
  async read(tab: Tab, options: ReadOptions, signal?: AbortSignal): Promise<PageElement[]> {
    const wanted = options.ref === undefined ? undefined : this.table(tab).resolve(tab, options.ref)
    const trees = await this.trees(tab, signal)
    const embedded = new Map([...trees.keys()].flatMap(frame => frame.within === undefined ? [] : [[`${frame.within.frame.id} ${frame.within.owner}`, frame]]))
    const found: PageElement[] = []
    const walk = (frame: PageFrame, root: AXNode, startDepth: number, showRoot: boolean): void => {
      const nodes = trees.get(frame) ?? []
      const byId = new Map(nodes.map(node => [node.nodeId, node]))
      // An explicit stack: a page chooses how deep its tree is.
      const pending: { node: AXNode; depth: number; inside: string }[] = [{ node: root, depth: startDepth, inside: '' }]
      for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
        const { node, depth, inside } = item
        const element = this.describe(tab, frame, node, depth)
        const inner = embedded.get(`${frame.id} ${node.backendDOMNodeId}`)
        const innerRoot = inner === undefined ? undefined : rootOf(trees.get(inner))
        if (inner !== undefined && innerRoot !== undefined) {
          const header = { ...element, role: 'frame', name: element.name || label(innerRoot.name), state: [inner.url.slice(0, MAX_LABEL)] }
          const before = found.push(header)
          if (depth < options.depth) walk(inner, innerRoot, depth + 1, false)
          // A frame without controls is of no interest to a caller who looks for some.
          if (options.filter === 'interactive' && found.length === before) found.pop()
          continue
        }
        const shown = !node.ignored && (node !== root || showRoot) && isShown(element, options.filter, inside)
        if (shown) found.push(element)
        const childDepth = shown ? depth + 1 : depth
        if (childDepth > options.depth) continue
        const children = (node.childIds ?? []).flatMap(id => byId.get(id) ?? [])
        for (const child of children.reverse()) pending.push({ node: child, depth: childDepth, inside: shown ? element.name : inside })
      }
    }
    const start = [...trees.keys()].find(({ id, loaderId }) =>
      wanted === undefined || (id === wanted.frameId && loaderId === wanted.loaderId))
    const nodes = start === undefined ? undefined : trees.get(start)
    const root = wanted === undefined ? rootOf(nodes) : nodes?.find(node => node.backendDOMNodeId === wanted.node)
    if (start !== undefined && root !== undefined) walk(start, root, 0, true)
    else if (options.ref !== undefined) throw staleRef(options.ref)
    return found
  }

  /**
   * Find elements by visible text, role, or CSS selector.
   * @param tab - open tab.
   * @param options - query and limit.
   * @param signal - cancellation.
   * @returns matching elements in document order, at most `limit`.
   */
  async find(tab: Tab, options: FindOptions, signal?: AbortSignal): Promise<PageElement[]> {
    if (options.by === 'css') return await this.findByCss(tab, options, signal)
    const query = options.query.toLowerCase()
    const all = await this.read(tab, { filter: 'all', depth: Number.POSITIVE_INFINITY }, signal)
    return all.filter(({ role, name, state }) => options.by === 'role'
      ? role.toLowerCase() === query
      : name.toLowerCase().includes(query) || state.some(entry => entry.toLowerCase().includes(query)),
    ).slice(0, options.limit)
  }

  private async findByCss(tab: Tab, options: FindOptions, signal?: AbortSignal): Promise<PageElement[]> {
    const found: PageElement[] = []
    for (const frame of await this.visibleFrames(tab, signal)) {
      if (found.length >= options.limit) break
      const ask = this.askFrame(frame, signal)
      const matches = async (): Promise<void> => {
        const { nodeIds } = await ask('DOM.querySelectorAll', { nodeId: await this.documentNode(frame, signal), selector: options.query }) as { nodeIds: number[] }
        for (const nodeId of nodeIds.slice(0, options.limit - found.length)) {
          const { nodes } = await ask('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false }) as { nodes: AXNode[] }
          const { node } = await ask('DOM.describeNode', { nodeId }) as { node: { backendNodeId: number; nodeName: string } }
          const described = this.describe(tab, frame, { nodeId: '', ignored: false, ...nodes[0], backendDOMNodeId: node.backendNodeId }, 0)
          found.push(PLAIN_ROLES.has(described.role) ? { ...described, role: node.nodeName.toLowerCase() } : described)
        }
      }
      await (frame.within === undefined ? matches() : this.unlessGone(tab, matches, undefined, signal))
    }
    return found
  }

  /** The id that selectors of a frame start from. Only the outermost document of a process can be asked for directly. */
  private async documentNode({ id, sessionId, within }: PageFrame, signal?: AbortSignal): Promise<number> {
    const ask = (method: string, params: Record<string, unknown>) => this.tabs.sendTo(sessionId, method, params, signal)
    const { root } = await ask('DOM.getDocument', { depth: 0 }) as { root: { nodeId: number } }
    if (within === undefined || within.processRoot) return root.nodeId
    const { node } = await ask('DOM.describeNode', { backendNodeId: within.owner }) as { node: { contentDocument?: { backendNodeId: number } } }
    if (node.contentDocument === undefined) throw new BrowserError(`The frame ${id} has no document.`, 'CDP_FAILED')
    const { nodeIds } = await ask('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: [node.contentDocument.backendNodeId] }) as { nodeIds: [number] }
    return nodeIds[0]
  }

  /**
   * Read the page's visible text, preferring its main part, and that of its frames below it.
   * @param tab - open tab.
   * @param signal - cancellation.
   * @returns the complete text; the caller bounds it.
   */
  async text(tab: Tab, signal?: AbortSignal): Promise<string> {
    const parts = await Promise.all((await this.visibleFrames(tab, signal)).map(async (frame) => {
      const read = async (): Promise<string> => {
        const context = frame.within === undefined ? {} : { contextId: await this.world(frame, signal) }
        const { result } = await this.askFrame(frame, signal)('Runtime.evaluate', { expression: PAGE_TEXT, returnByValue: true, ...context }) as { result: { value?: unknown } }
        return typeof result.value === 'string' ? result.value : ''
      }
      if (frame.within === undefined) return await read()
      const text = await this.unlessGone(tab, read, '', signal)
      return text === '' ? '' : `frame ${JSON.stringify(frame.within.name)} ${frame.url.slice(0, MAX_LABEL)}\n${text}`
    }))
    return parts.filter(part => part !== '').join('\n\n')
  }

  /**
   * Set the value of a form element and report the change to the page.
   * @param tab - open tab.
   * @param ref - the element.
   * @param value - text, option value or label, or `true`/`false` for a checkbox.
   * @param submit - also request submission and check that the form dispatches a submit event.
   * @param signal - cancellation.
   * @throws {BrowserError} `CDP_FAILED` when the field rejects the value or the form does not dispatch a submit event.
   */
  async fill(tab: Tab, ref: string, value: string, submit: boolean, signal?: AbortSignal): Promise<void> {
    const { frame: { sessionId }, node: backendNodeId } = await this.element(tab, ref, signal)
    const objectId = await this.tabs.sendTo(sessionId, 'DOM.resolveNode', { backendNodeId }, signal)
      .then(answer => (answer.object as { objectId: string }).objectId, (error: unknown) => { throw nodeFailure(ref, error) })
    try {
      const { result, exceptionDetails } = await this.tabs.sendTo(sessionId, 'Runtime.callFunctionOn', {
        objectId, functionDeclaration: FILL, arguments: [{ value }, { value: submit }], returnByValue: true, userGesture: true,
      }, signal) as { result: { value?: { problem: string; page?: string } }; exceptionDetails?: { text: string } }
      if (exceptionDetails !== undefined) throw pageTextError(`${ref} could not be filled, because a script of the page failed.`, 'CDP_FAILED', exceptionDetails.text)
      if (result.value !== undefined) {
        const { problem, page } = result.value
        throw page === undefined ? new BrowserError(`${ref} ${problem}`, 'CDP_FAILED') : pageTextError(`${ref} ${problem}`, 'CDP_FAILED', page)
      }
    } finally {
      // The document can be gone after a submit; the browser then frees the object itself.
      await this.tabs.sendTo(sessionId, 'Runtime.releaseObject', { objectId }).catch(() => {})
    }
    await this.settle(tab, signal)
  }

  /**
   * Choose files in a file field.
   * @param tab - open tab.
   * @param ref - the field.
   * @param paths - files the browser may read.
   * @param signal - cancellation.
   * @throws {BrowserError} `CDP_FAILED` when the element is not a file field or takes one file only, or the refusal of
   *   another site whose frame the field is in.
   */
  async chooseFiles(tab: Tab, ref: string, paths: readonly string[], signal?: AbortSignal): Promise<void> {
    const { frame, node: backendNodeId } = await this.element(tab, ref, signal)
    // The file leaves to the site of the frame, not to the one the user sees in the address field.
    this.tabs.assertSiteAllowed(tab, frame.site)
    const { node } = await this.tabs.sendTo(frame.sessionId, 'DOM.describeNode', { backendNodeId }, signal)
      .catch((error: unknown) => { throw nodeFailure(ref, error) }) as { node: { nodeName: string; attributes?: string[] } }
    const attributes = node.attributes ?? []
    const attribute = (name: string): string | undefined => {
      const at = attributes.findIndex((entry, index) => index % 2 === 0 && entry === name)
      return at === -1 ? undefined : attributes[at + 1]
    }
    if (node.nodeName !== 'INPUT' || attribute('type')?.toLowerCase() !== 'file') throw new BrowserError(`${ref} is not a file field`, 'CDP_FAILED')
    if (paths.length > 1 && attribute('multiple') === undefined) throw new BrowserError(`${ref} takes one file only`, 'CDP_FAILED')
    await this.tabs.sendTo(frame.sessionId, 'DOM.setFileInputFiles', { backendNodeId, files: paths }, signal)
    await this.settle(tab, signal)
  }

  /**
   * Point at a position or element.
   * @param tab - open tab.
   * @param pointer - action, target, and held modifier keys.
   * @param signal - cancellation. A click that began still releases the button.
   * @throws {BrowserError} `ELEMENT_COVERED` when something else would receive a press on the element; nothing is pressed then.
   */
  async point(tab: Tab, pointer: PointerAction, signal?: AbortSignal): Promise<void> {
    // A release can end a drag, whose own picture is then under the pointer.
    const presses = pointer.action !== 'hover' && pointer.action !== 'mouseup'
    const at = await this.locate(tab, pointer.target, signal, { uncovered: presses })
    const modifiers = modifierBits(pointer.modifiers ?? [])
    const mouse = (type: string, extra: Record<string, unknown> = {}) =>
      this.tabs.send(tab, 'Input.dispatchMouseEvent', { type, ...at, modifiers, ...extra }, signal)
    await mouse('mouseMoved', this.held.has(tab) ? { button: 'left', buttons: 1 } : {})
    const button = pointer.action === 'right_click' ? 'right' : 'left'
    switch (pointer.action) {
      case 'hover':
        break
      case 'mousedown':
        this.held.add(tab)
        await mouse('mousePressed', { button, clickCount: 1 })
        break
      case 'mouseup':
        this.held.delete(tab)
        await mouse('mouseReleased', { button, clickCount: 1 })
        break
      default: {
        const clicks = { click: 1, right_click: 1, double_click: 2, triple_click: 3 }[pointer.action]
        for (let clickCount = 1; clickCount <= clicks; clickCount++) {
          signal?.throwIfAborted()
          try {
            await mouse('mousePressed', { button, clickCount })
          } finally {
            await this.tabs.send(tab, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, modifiers, button, clickCount })
          }
        }
      }
    }
    await this.settle(tab, signal)
  }

  /**
   * Drag with the left button held. Both endpoints must already be visible so the source cannot move during lookup.
   * @param tab - open tab.
   * @param from - where to press.
   * @param to - where to release.
   * @param signal - cancellation. The button is released even then.
   */
  async drag(tab: Tab, from: PageTarget, to: PageTarget, signal?: AbortSignal): Promise<void> {
    const start = await this.locate(tab, from, signal, { scroll: false })
    const end = await this.locate(tab, to, signal, { scroll: false })
    const mouse = (type: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}) =>
      this.tabs.send(tab, 'Input.dispatchMouseEvent', { type, ...at, ...extra })
    await mouse('mouseMoved', start)
    await mouse('mousePressed', start, { button: 'left', clickCount: 1 })
    let at = start
    try {
      const steps = 10
      for (let step = 1; step <= steps; step++) {
        signal?.throwIfAborted()
        at = { x: start.x + (end.x - start.x) * step / steps, y: start.y + (end.y - start.y) * step / steps }
        await mouse('mouseMoved', at, { button: 'left', buttons: 1 })
      }
    } finally {
      await mouse('mouseReleased', at, { button: 'left', clickCount: 1 })
    }
    await this.settle(tab, signal)
  }

  /**
   * Turn the mouse wheel.
   * @param tab - open tab.
   * @param direction - where the content moves into view from.
   * @param amount - wheel steps.
   * @param target - position to scroll at; the middle of the page when omitted.
   * @param signal - cancellation.
   */
  async scroll(
    tab: Tab,
    direction: 'up' | 'down' | 'left' | 'right',
    amount: number,
    target?: PageTarget,
    signal?: AbortSignal,
  ): Promise<void> {
    const at = await this.locate(tab, target ?? { x: tab.viewport.width / 2, y: tab.viewport.height / 2 }, signal)
    const distance = amount * WHEEL_STEP * (direction === 'up' || direction === 'left' ? -1 : 1)
    const vertical = direction === 'up' || direction === 'down'
    await this.tabs.send(tab, 'Input.dispatchMouseEvent', {
      type: 'mouseWheel', ...at, deltaX: vertical ? 0 : distance, deltaY: vertical ? distance : 0,
    }, signal)
    await this.settle(tab, signal)
  }

  /**
   * Type text into the focused element.
   * @param tab - open tab.
   * @param text - text; a line break presses Enter.
   * @param signal - cancellation. Characters already typed stay.
   */
  async type(tab: Tab, text: string, signal?: AbortSignal): Promise<void> {
    for (const part of text.split(/(\r?\n)/u)) {
      if (part === '') continue
      if (part.endsWith('\n')) await this.press(tab, keyStrokes('Enter'), signal)
      else await this.tabs.send(tab, 'Input.insertText', { text: part }, signal)
    }
    await this.settle(tab, signal)
  }

  /**
   * Press a key or key combination, or several separated by spaces.
   * @param tab - open tab.
   * @param keys - for example `Enter`, `Control+a`, or `Tab Tab Space`.
   * @param signal - cancellation.
   */
  async key(tab: Tab, keys: string, signal?: AbortSignal): Promise<void> {
    await this.press(tab, keyStrokes(keys), signal)
    await this.settle(tab, signal)
  }

  private async press(tab: Tab, strokes: readonly KeyStroke[], signal?: AbortSignal): Promise<void> {
    for (const { text, commands, ...stroke } of strokes) {
      await this.tabs.send(tab, 'Input.dispatchKeyEvent', {
        type: text === undefined ? 'rawKeyDown' : 'keyDown', ...stroke, ...text === undefined ? {} : { text }, commands,
      }, signal)
      await this.tabs.send(tab, 'Input.dispatchKeyEvent', { type: 'keyUp', ...stroke }, signal)
    }
  }

  /**
   * Change the page area.
   * @param tab - open tab.
   * @param size - wanted size; values outside the supported range are moved to its edge.
   * @param signal - cancellation.
   * @returns the size in effect.
   */
  async resize(tab: Tab, size: Viewport, signal?: AbortSignal): Promise<Viewport> {
    const { minWidth, minHeight, maxWidth, maxHeight } = VIEWPORT_LIMITS
    const viewport = {
      width: Math.min(maxWidth, Math.max(minWidth, Math.round(size.width))),
      height: Math.min(maxHeight, Math.max(minHeight, Math.round(size.height))),
    }
    await this.tabs.resize(tab, viewport, signal)
    return viewport
  }

  /**
   * Capture the visible part of the page.
   * @param tab - open tab.
   * @param signal - cancellation.
   * @returns base64 PNG data, one image pixel per CSS pixel.
   */
  async screenshot(tab: Tab, signal?: AbortSignal): Promise<string> {
    return String((await this.tabs.send(tab, 'Page.captureScreenshot', { format: 'png' }, signal)).data)
  }

  /**
   * Run a script in the page.
   * @param tab - open tab.
   * @param code - statements; the last expression is the result, and `await` works at the top level.
   * @param timeoutMs - deadline of the script.
   * @param signal - cancellation of the wait.
   * @returns the result as JSON text; `undefined` becomes `null`.
   * @throws {BrowserError} `JS_EVAL_FAILED` or `CDP_TIMEOUT`.
   */
  async evaluate(tab: Tab, code: string, timeoutMs: number, signal?: AbortSignal): Promise<string> {
    const deadline = timeoutMs + 1_000
    const answer = async (method: string, params: Record<string, unknown>): Promise<ScriptResult> => {
      const { result, exceptionDetails } = await this.tabs.send(tab, method, params, signal, deadline)
        .catch((error: unknown) => { throw scriptFailure(error) }) as { result: ScriptResult; exceptionDetails?: ScriptException }
      if (exceptionDetails === undefined) return result
      const { exception, text } = exceptionDetails
      const thrown = exception?.description ?? (exception?.value === undefined ? text : JSON.stringify(exception.value))
      throw pageTextError('The script threw an exception.', 'JS_EVAL_FAILED', thrown)
    }
    // This ends a busy loop inside the page; the command deadline ends the wait for a promise. Chromium's own `timeout`
    // would go on while a dialog of the script waits for the user.
    const stopTimer = this.tabs.timer(tab, timeoutMs, () => { void this.endBusyScript(tab) })
    const last = await answer('Runtime.evaluate', { expression: code, replMode: true, awaitPromise: true }).finally(stopTimer)
    let result = last
    if (last.objectId !== undefined) {
      try {
        // REPL mode allows `await` but leaves a promise in the last expression unsettled.
        result = last.subtype === 'promise'
          ? await answer('Runtime.awaitPromise', { promiseObjectId: last.objectId, returnByValue: true })
          : await answer('Runtime.callFunctionOn', { objectId: last.objectId, functionDeclaration: 'function () { return this }', returnByValue: true })
      } finally {
        await this.tabs.send(tab, 'Runtime.releaseObject', { objectId: last.objectId }).catch(() => {})
      }
    }
    if (result.value !== undefined) return JSON.stringify(result.value)
    return result.type === 'undefined' ? 'null' : JSON.stringify(result.description ?? result.type)
  }

  /** End a script that keeps the page busy. Without one, Chromium would end the next script instead. */
  private async endBusyScript(tab: Tab): Promise<void> {
    const idle = await this.tabs.send(tab, 'Runtime.evaluate', { expression: '0' }, undefined, BUSY_AFTER_MS).then(() => true, () => false)
    if (!idle) await this.tabs.send(tab, 'Runtime.terminateExecution').catch(() => {})
  }

  /**
   * Wait until text or an element is visible, or no longer is. It also waits through navigations.
   * @param tab - open tab.
   * @param options - what to wait for, and the longest wait.
   * @param signal - cancellation.
   * @throws {BrowserError} `WAIT_TIMED_OUT`, or `CDP_FAILED` for an invalid selector.
   */
  async waitFor(tab: Tab, { query, by, state, timeoutMs }: WaitOptions, signal?: AbortSignal): Promise<void> {
    let over = false
    const isOver = (): boolean => over
    const timedOut = () => new BrowserError(
      `${by === 'text' ? 'The text' : 'An element for the selector'} ${JSON.stringify(query)} was ${state === 'visible' ? 'not visible' : 'still visible'} after ${timeoutMs} ms.`, 'WAIT_TIMED_OUT')
    const stopTimer = this.tabs.timer(tab, timeoutMs, () => { over = true })
    try {
      for (;;) {
        if (await this.isVisible(tab, query, by, signal) === (state === 'visible')) return
        if (isOver()) throw timedOut()
        await sleep(WAIT_INTERVAL_MS, undefined, { signal })
      }
    } finally {
      stopTimer()
    }
  }

  /** @returns undefined while a document is still arriving, which says nothing about its content. */
  private async isVisible(tab: Tab, query: string, by: 'text' | 'css', signal?: AbortSignal): Promise<boolean | undefined> {
    const look = async (frame: PageFrame): Promise<boolean | undefined> => {
      let answer: { result: { value?: boolean | null }; exceptionDetails?: ScriptException }
      try {
        answer = await this.askFrame(frame, signal)('Runtime.evaluate', {
          contextId: await this.world(frame, signal), expression: `(${IS_VISIBLE})(${JSON.stringify(query)}, ${JSON.stringify(by)})`, returnByValue: true,
        }) as typeof answer
      } catch (error: unknown) {
        if (error instanceof BrowserError && this.tabs.has(tab)) {
          // A navigation takes the script's world with it.
          if (error.code === 'CDP_FAILED') return undefined
          if (error.code === 'CDP_TIMEOUT' && frame.within !== undefined) return false
        }
        throw error
      }
      if (answer.exceptionDetails !== undefined) throw new BrowserError(`${JSON.stringify(query)} is not a valid CSS selector.`, 'CDP_FAILED')
      return answer.result.value ?? undefined
    }
    const page = await look(mainFrame(tab))
    if (page === true) return true
    const frames = await this.unlessGone(tab, () => this.visibleFrames(tab, signal), undefined, signal)
    if (frames === undefined) return undefined
    const answers = [page, ...await Promise.all(frames.slice(1).map(look))]
    if (answers.includes(true)) return true
    return answers.includes(undefined) ? undefined : false
  }

  private async world(frame: PageFrame, signal?: AbortSignal): Promise<number> {
    const { executionContextId } = await this.askFrame(frame, signal)('Page.createIsolatedWorld', { frameId: frame.id, worldName: WORLD })
    return executionContextId as number
  }

  /** Send commands to a frame. A stuck one may hold up only itself. */
  private askFrame({ sessionId, within }: PageFrame, signal?: AbortSignal) {
    return (method: string, params: Record<string, unknown>) =>
      this.tabs.sendTo(sessionId, method, params, signal, within === undefined ? undefined : FRAME_ANSWER_MS)
  }

  /** Embedded documents come and go, and some never answer. Reading goes on without them. */
  private async unlessGone<T, F>(tab: Tab, read: () => Promise<T>, fallback: F, signal?: AbortSignal): Promise<T | F> {
    try {
      return await read()
    } catch (error: unknown) {
      signal?.throwIfAborted()
      if (error instanceof BrowserError && (error.code === 'CDP_FAILED' || error.code === 'CDP_TIMEOUT') && this.tabs.has(tab)) return fallback
      throw error
    }
  }

  private async visibleFrames(tab: Tab, signal?: AbortSignal): Promise<PageFrame[]> {
    const frames = await listFrames(this.tabs, tab, signal)
    this.table(tab).keep(frames)
    return frames.filter(frame => frame.visible)
  }

  /** Find the document an element is in. It must be the one the ref was made for. */
  private async element(tab: Tab, ref: string, signal?: AbortSignal): Promise<{ frame: PageFrame; node: number }> {
    const { node, frameId, loaderId } = this.table(tab).resolve(tab, ref)
    if (frameId === tab.targetId) return { frame: mainFrame(tab), node }
    const frame = (await listFrames(this.tabs, tab, signal)).find(entry => entry.id === frameId && entry.loaderId === loaderId)
    if (frame === undefined) throw staleRef(ref)
    return { frame, node }
  }

  /** Give the page a moment to react, and a navigation it started a chance to finish. */
  private async settle(tab: Tab, signal?: AbortSignal): Promise<void> {
    const { generation } = tab
    await sleep(100, undefined, { signal })
    // The dialog ends with the call, so this wait needs no signal of its own.
    while (tab.openDialog !== undefined) {
      await tab.openDialog.settled
      await sleep(100, undefined, { signal })
    }
    signal?.throwIfAborted()
    if (!this.tabs.has(tab)) return
    if (tab.loading || tab.generation !== generation) {
      for (let waited = 0; waited < 3_000 && this.tabs.has(tab) && !(tab.milestones.has('DOMContentLoaded') && !tab.loading); waited += 50) await sleep(50, undefined, { signal })
    }
    if (!this.tabs.has(tab)) return
    await this.tabs.refreshTitles()
  }

  private table(tab: Tab): RefTable {
    let table = this.tables.get(tab)
    if (table === undefined) this.tables.set(tab, table = new RefTable())
    return table
  }

  /**
   * Find the element at a position, or the one with the keyboard focus, also inside frames.
   * @param tab - open tab.
   * @param at - position in the page area, or null for the focus.
   * @param signal - cancellation.
   * @returns the control around the position, or the innermost element; undefined when there is none or the page is changing.
   */
  async elementAt(tab: Tab, at: Point | null, signal?: AbortSignal): Promise<BrowserElementView | undefined> {
    return await this.unlessGone(tab, async () => {
      const frames = await this.visibleFrames(tab, signal)
      for (let frame: PageFrame | undefined = frames[0]; frame !== undefined;) {
        const ask = this.askFrame(frame, signal)
        const point = at === null ? null : (await frameArea(this.tabs, tab, frame, signal)).toFrame(at)
        const { result } = await ask('Runtime.evaluate', {
          contextId: await this.world(frame, signal), expression: `(${ELEMENT_AT})(${JSON.stringify(point)})`,
        }) as { result: { objectId?: string } }
        const { objectId } = result
        if (objectId === undefined) return undefined
        try {
          const { node } = await ask('DOM.describeNode', { objectId }) as { node: { backendNodeId: number } }
          const outer: PageFrame = frame
          const inner = frames.find(({ within }) => within?.frame === outer && within.owner === node.backendNodeId)
          if (inner !== undefined) {
            frame = inner
            continue
          }
          const { nodes } = await ask('Accessibility.getPartialAXTree', { objectId, fetchRelatives: false }) as { nodes: AXNode[] }
          const element = this.describe(tab, frame, { nodeId: '', ignored: false, ...nodes[0], backendDOMNodeId: node.backendNodeId }, 0)
          const ref = element.ref ?? this.table(tab).assign(tab, frame, node.backendNodeId)
          const boxes = await this.boxes(tab, ref, frame, node.backendNodeId, false, signal)
          if (boxes.length === 0) return undefined
          const corners = boxes.flatMap(box => [{ x: box.left, y: box.top }, { x: box.right, y: box.bottom }])
          const { left, top, right, bottom } = boundingBox(corners)
          const facts = await ask('Runtime.callFunctionOn', { objectId, functionDeclaration: IDENTIFY, returnByValue: true }) as {
            result: { value: { tag: string; selector: string } }
          }
          return {
            ref, role: PLAIN_ROLES.has(element.role) ? '' : element.role, name: element.name, ...facts.result.value,
            ...element.frame === undefined ? {} : { frame: element.frame },
            box: { x: left, y: top, width: right - left, height: bottom - top },
          }
        } finally {
          ask('Runtime.releaseObject', { objectId }).catch(() => {})
        }
      }
      return undefined
    }, undefined, signal)
  }

  /** The elements of every visible document that answers, the page itself first. */
  private async trees(tab: Tab, signal?: AbortSignal): Promise<Map<PageFrame, AXNode[]>> {
    const trees = await Promise.all((await this.visibleFrames(tab, signal)).map(async (frame) => {
      const read = async () => (await this.askFrame(frame, signal)('Accessibility.getFullAXTree', frame.within === undefined ? {} : { frameId: frame.id })).nodes as AXNode[]
      return [frame, frame.within === undefined ? await read() : await this.unlessGone(tab, read, undefined, signal)] as const
    }))
    return new Map(trees.flatMap(([frame, nodes]) => nodes === undefined ? [] : [[frame, nodes]]))
  }

  private describe(tab: Tab, frame: PageFrame, node: AXNode, depth: number): PageElement {
    const role = label(node.role)
    const value = label(node.value)
    const state = [
      ...value === '' ? [] : [`value=${JSON.stringify(value)}`],
      ...(node.properties ?? []).flatMap(({ name, value: { value: setting } }) => {
        if (!STATES.has(name) || setting === false || setting === 'false') return []
        return [setting === true ? name : `${name}=${String(setting)}`]
      }),
    ]
    const ref = node.backendDOMNodeId === undefined || role === 'StaticText' ? {} : { ref: this.table(tab).assign(tab, frame, node.backendDOMNodeId) }
    const place = frame.within === undefined ? {} : { frame: frame.url.slice(0, MAX_LABEL) }
    return { ...ref, role, name: label(node.name), state, depth, ...place }
  }

  /** Find the point for a target. With `uncovered`, it is one where the element itself receives a press. */
  private async locate(
    tab: Tab, target: PageTarget, signal?: AbortSignal, { scroll = true, uncovered = false } = {},
  ): Promise<{ x: number; y: number }> {
    const { width, height } = tab.viewport
    if ('x' in target) {
      if (target.x >= 0 && target.y >= 0 && target.x < width && target.y < height) return { x: target.x, y: target.y }
      throw new BrowserError(`(${target.x}, ${target.y}) is outside the page area of ${width}x${height}.`, 'COORDINATE_OUT_OF_BOUNDS')
    }
    const { frame, node } = await this.element(tab, target.ref, signal)
    let cover: string | undefined
    for (const grace of [COVER_GRACE_MS, 0]) {
      const boxes = await this.boxes(tab, target.ref, frame, node, scroll, signal)
      const points = boxes.flatMap(box => [0.5, 0.2, 0.8].flatMap(x => (x === 0.5 ? [0.5] : [0.2, 0.8]).map(y => ({
        x: box.left + (box.right - box.left) * x, y: box.top + (box.bottom - box.top) * y,
      }))))
      const [center] = points
      if (center === undefined) throw new BrowserError(`The element ${target.ref} is not visible on the page.`, 'CDP_FAILED')
      if (!uncovered) return center
      const hit = await this.hitTest(tab, target.ref, frame, node, points.slice(0, MAX_HIT_POINTS), signal)
      if (hit.free !== undefined) return hit.free
      cover = hit.cover
      await sleep(grace, undefined, { signal })
    }
    throw pageTextError(
      `Another element covers ${target.ref}, so nothing was clicked. Close or move what covers it, then read the page again.`,
      'ELEMENT_COVERED', `On top: ${cover ?? ''}`,
    )
  }

  /** The visible parts of an element in the page area. */
  private async boxes(
    tab: Tab, ref: string, frame: PageFrame, backendNodeId: number, scroll: boolean, signal?: AbortSignal,
  ): Promise<Box[]> {
    try {
      if (scroll) {
        for (const { frame: outer, owner } of path(frame)) await this.tabs.sendTo(outer.sessionId, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: owner }, signal)
        await this.tabs.sendTo(frame.sessionId, 'DOM.scrollIntoViewIfNeeded', { backendNodeId }, signal)
      }
      const moves = scroll && path(frame).some(({ frame: outer }) => outer.sessionId !== frame.sessionId)
      let before = ''
      for (let attempt = 1; ; attempt++) {
        const { clip, toPage } = await frameArea(this.tabs, tab, frame, signal)
        const { quads } = await this.tabs.sendTo(frame.sessionId, 'DOM.getContentQuads', { backendNodeId }, signal) as { quads: number[][] }
        const boxes = quads.map(quad => intersect(boundingBox(quadPoints(quad).map(toPage)), clip))
          .filter(({ left, right, top, bottom }) => right - left >= 1 && bottom - top >= 1)
        const now = JSON.stringify(boxes)
        if (!moves || now === before || attempt === MEASURE_ATTEMPTS) return boxes
        before = now
        await sleep(100, undefined, { signal })
      }
    } catch (error) {
      throw nodeFailure(ref, error)
    }
  }

  /** Find the first point where a press reaches the element, or what is on top of it. Something can also cover the frame around it. */
  private async hitTest(
    tab: Tab, ref: string, frame: PageFrame, backendNodeId: number, points: readonly Point[], signal?: AbortSignal,
  ): Promise<{ free?: Point; cover?: string }> {
    let left = points
    for (const { frame: at, owner } of [...path(frame), { frame, owner: backendNodeId }]) {
      const { toFrame } = await frameArea(this.tabs, tab, at, signal)
      const executionContextId = await this.world(at, signal)
      const objectId = await this.tabs.sendTo(at.sessionId, 'DOM.resolveNode', { backendNodeId: owner, executionContextId }, signal)
        .then(answer => (answer.object as { objectId: string }).objectId, (error: unknown) => { throw nodeFailure(ref, error) })
      try {
        const { result } = await this.tabs.sendTo(at.sessionId, 'Runtime.callFunctionOn', {
          objectId, functionDeclaration: HIT_TEST, arguments: [{ value: left.map(toFrame) }], returnByValue: true,
        }, signal) as { result: { value?: { reached: number[]; cover?: string } } }
        const { reached, cover } = result.value ?? {}
        if (reached !== undefined) left = reached.flatMap(index => left[index] ?? [])
        if (left.length === 0) return cover === undefined ? {} : { cover }
      } finally {
        await this.tabs.sendTo(at.sessionId, 'Runtime.releaseObject', { objectId }).catch(() => {})
      }
    }
    return left[0] === undefined ? {} : { free: left[0] }
  }
}

/** The elements that embed a frame, outermost first, each with the document it is in. */
function path(frame: PageFrame): { frame: PageFrame; owner: number }[] {
  const { within } = frame
  return within === undefined ? [] : [...path(within.frame), within]
}

function rootOf(nodes: readonly AXNode[] | undefined): AXNode | undefined {
  return nodes?.find(node => node.parentId === undefined)
}

/** A node the browser no longer knows is a stale ref; one without a box is only hidden. */
function nodeFailure(ref: string, error: unknown): unknown {
  if (!(error instanceof BrowserError) || error.code !== 'CDP_FAILED') return error
  if (/layout object|content quads|box model/iu.test(error.message)) {
    return new BrowserError(`The element ${ref} is not visible on the page.`, 'CDP_FAILED', { cause: error })
  }
  return staleRef(ref, error)
}

function scriptFailure(error: unknown): unknown {
  if (!(error instanceof BrowserError) || error.code !== 'CDP_FAILED') return error
  return new BrowserError(`The script did not finish: ${error.message}`, 'JS_EVAL_FAILED', { cause: error })
}

function label(value: AXValue | undefined): string {
  if (value?.value === undefined) return ''
  const text = (typeof value.value === 'string' ? value.value : JSON.stringify(value.value)).replace(/\s+/gu, ' ').trim()
  return text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL)}…` : text
}

function isShown({ role, name }: PageElement, filter: ReadOptions['filter'], inside: string): boolean {
  if (filter === 'interactive') return INTERACTIVE_ROLES.has(role)
  if (NOISE_ROLES.has(role)) return false
  // A link named "Home" contains the text "Home".
  if (role === 'StaticText') return name !== '' && name !== inside
  return name !== '' || !PLAIN_ROLES.has(role)
}

const PAGE_TEXT = `(() => {
  const main = document.querySelector('main, [role=main], article');
  const text = main?.innerText?.trim();
  return text && text.length > 200 ? text : document.body?.innerText?.trim() ?? '';
})()`

/**
 * Returns the points where a press reaches `this`, and describes what is on top at the first other one. A press on the
 * element's own label counts, because styled checkboxes hide the field behind it. The root's own hit test reports
 * nothing inside other shadow trees, only their hosts.
 */
const HIT_TEST = `function (points) {
  const all = [...points.keys()];
  if (!(this instanceof Element)) return { reached: all };
  const root = this.getRootNode();
  if (typeof root.elementFromPoint !== 'function') return { reached: all };
  const control = 'a, button, input, select, textarea';
  const reaches = hit => {
    if (this.contains(hit)) return true;
    for (const label of this.labels ?? []) {
      const inner = hit.closest(control);
      if (label.contains(hit) && (!inner || inner === this || inner.contains(label))) return true;
    }
    const slots = this instanceof HTMLSlotElement ? [this] : this.querySelectorAll('slot');
    for (const slot of slots) if (slot.assignedNodes({ flatten: true }).some(node => node.contains(hit))) return true;
    return getComputedStyle(this).pointerEvents === 'none' && hit.contains(this);
  };
  let cover;
  const reached = all.filter(index => {
    const hit = root.elementFromPoint(points[index].x, points[index].y);
    if (!hit || reaches(hit)) return true;
    cover ??= hit;
    return false;
  });
  if (reached.length > 0) return { reached };
  const names = ['id', 'role', 'aria-label', 'class'].flatMap(name => cover.hasAttribute(name) ? [name + '=' + JSON.stringify(cover.getAttribute(name).slice(0, 100))] : []);
  const text = (cover.innerText ?? '').replace(/\\s+/g, ' ').trim().slice(0, 200);
  return { reached, cover: '<' + [cover.localName, ...names].join(' ') + '>' + (text && ' ' + JSON.stringify(text)) };
}`

/** Returns the element at a point, or the focused one. A point on the picture of a button means the button. */
const ELEMENT_AT = `point => {
  const within = root => point ? root.elementFromPoint(point.x, point.y) : root.activeElement;
  let hit = within(document);
  for (let inner = hit?.shadowRoot && within(hit.shadowRoot); inner && inner !== hit; inner = hit.shadowRoot && within(hit.shadowRoot)) hit = inner;
  if (!point) return hit === document.body || hit === document.documentElement ? null : hit;
  const control = 'a[href], button, select, summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=switch]';
  return hit?.closest(control) ?? hit?.closest('svg') ?? hit;
}`

/** Returns the tag of \`this\` and the shortest selector of a few kinds that matches nothing else in its document. */
const IDENTIFY = `function () {
  const root = this.getRootNode();
  const only = (selector, element) => {
    try { const found = root.querySelectorAll(selector); return found.length === 1 && found[0] === element; } catch { return false; }
  };
  const own = element => {
    const tag = CSS.escape(element.localName);
    if (element.id && only('#' + CSS.escape(element.id), element)) return '#' + CSS.escape(element.id);
    for (const name of ['data-testid', 'name', 'aria-label', 'href']) {
      const value = element.getAttribute(name);
      const selector = value && value.length <= 80 && tag + '[' + name + '="' + CSS.escape(value) + '"]';
      if (selector && only(selector, element)) return selector;
    }
  };
  let selector = own(this);
  for (let element = this, path = ''; !selector && element; element = element.parentElement) {
    const alike = [...(element.parentNode?.children ?? [])].filter(other => other.localName === element.localName);
    const step = CSS.escape(element.localName) + (alike.length > 1 ? ':nth-of-type(' + (alike.indexOf(element) + 1) + ')' : '');
    path = path ? step + ' > ' + path : step;
    const start = element.parentElement && own(element.parentElement);
    if (only(path, this)) selector = path;
    else if (start && only(start + ' > ' + path, this)) selector = start + ' > ' + path;
    if (path.length > 200) break;
  }
  return { tag: this.localName.slice(0, 60), selector: selector && selector.length <= 200 ? selector : '' };
}`

/** Returns whether text or an element can be seen, or null while the document is still arriving. */
const IS_VISIBLE = `(query, by) => {
  const roots = [document];
  if (by === 'css') {
    const found = [...document.querySelectorAll(query)];
    if (found.some(element => element.checkVisibility({ visibilityProperty: true }) && [...element.getClientRects()].some(box => box.width > 0 && box.height > 0))) return true;
    return document.readyState === 'loading' ? null : false;
  }
  const flat = text => text.replace(/\\s+/g, ' ').trim().toLowerCase();
  const wanted = flat(query);
  for (const root of roots) {
    const shown = root === document ? [document.body] : [...root.children];
    if (shown.some(element => flat(element?.innerText ?? '').includes(wanted))) return true;
    for (const element of root.querySelectorAll('*')) if (element.shadowRoot && element.checkVisibility()) roots.push(element.shadowRoot);
  }
  return document.readyState === 'loading' ? null : false;
}`

/**
 * Returns what is wrong, with any text of the page kept apart, or nothing. The prototype's setter is used because
 * frameworks replace the element's own.
 */
const FILL = `function (value, submit) {
  if (!this.isConnected) return { problem: 'is no longer on the page. Read the page again.' };
  if (this.disabled || this.readOnly) return { problem: 'does not accept input.' };
  const changed = () => { for (const type of ['input', 'change']) this.dispatchEvent(new Event(type, { bubbles: true })); };
  const set = (prototype, name, next) => { Object.getOwnPropertyDescriptor(prototype, name).set.call(this, next); };
  this.focus?.();
  if (this instanceof HTMLSelectElement) {
    const option = [...this.options].find(entry => entry.value === value) ?? [...this.options].find(entry => entry.label.trim() === value.trim());
    const labels = [...this.options].slice(0, 50).map(entry => entry.label).join(', ');
    if (!option) return { problem: 'has no option ' + JSON.stringify(value) + '.', page: 'Options: ' + labels };
    this.value = option.value;
    changed();
  } else if (this instanceof HTMLInputElement && (this.type === 'checkbox' || this.type === 'radio')) {
    if (value !== 'true' && value !== 'false') return { problem: 'takes only true or false.' };
    const wanted = value === 'true';
    if (this.checked !== wanted) this.click();
    if (this.checked !== wanted) return { problem: 'did not take the requested checked state.' };
  } else if (this instanceof HTMLInputElement && this.type === 'file') {
    return { problem: 'is a file field, which this tool cannot fill.' };
  } else if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) {
    set(this instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value', value);
    if (this.value !== value) return { problem: 'did not take the value.', page: 'It now contains ' + JSON.stringify(this.value) };
    changed();
  } else if (this.isContentEditable) {
    const range = document.createRange();
    range.selectNodeContents(this);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    document.execCommand('insertText', false, value);
  } else return { problem: 'is not a form field.' };
  if (submit) {
    if (!this.form) return { problem: 'was filled, but it belongs to no form that could be submitted.' };
    const form = this.form;
    let requested = false;
    const observe = event => { if (event.target === form) requested = true; };
    form.addEventListener('submit', observe, true);
    try { form.requestSubmit(); }
    finally { form.removeEventListener('submit', observe, true); }
    if (!requested) return { problem: 'was filled, but no submit event was observed. Check form validation.' };
  }
}`
