/** What a caller can do with one page: read it, point at it, type into it, run a script in it. @module */

import { setTimeout as sleep } from 'node:timers/promises'
import { BrowserError, pageTextError } from './error.ts'
import { keyStrokes, modifierBits, type KeyModifier, type KeyStroke } from './keys.ts'
import type { BrowserTabs, Tab, Viewport } from './tabs.ts'

/** One element of a page as a caller sees it. */
export interface PageElement {
  /** Handle for later calls. It stays valid until the tab opens another document. */
  readonly ref?: string
  readonly role: string
  readonly name: string
  /** Current value and states such as `checked` or `disabled`. */
  readonly state: readonly string[]
  /** Distance from the root of the reading. */
  readonly depth: number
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

/** Elements longer than this are cut; a page controls every name and value. */
const MAX_LABEL = 300

/** Refs of one document. Numbers are never reused, so an old ref cannot come to mean another element. */
class RefTable {
  private next = 0
  private loaderId = ''
  private readonly nodes = new Map<string, number>()
  private readonly refs = new Map<number, string>()

  private sync(tab: Tab): void {
    if (this.loaderId === tab.loaderId) return
    this.loaderId = tab.loaderId
    this.nodes.clear()
    this.refs.clear()
  }

  assign(tab: Tab, node: number): string {
    this.sync(tab)
    let ref = this.refs.get(node)
    if (ref === undefined) {
      ref = `e${++this.next}`
      this.refs.set(node, ref)
      this.nodes.set(ref, node)
    }
    return ref
  }

  resolve(tab: Tab, ref: string): number {
    this.sync(tab)
    const node = this.nodes.get(ref)
    if (node === undefined) throw staleRef(ref)
    return node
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
    const nodes = await this.tree(tab, signal)
    const byId = new Map(nodes.map(node => [node.nodeId, node]))
    let root = nodes.find(node => node.parentId === undefined)
    if (options.ref !== undefined) {
      const wanted = this.table(tab).resolve(tab, options.ref)
      root = nodes.find(node => node.backendDOMNodeId === wanted)
      if (root === undefined) throw staleRef(options.ref)
    }
    if (root === undefined) return []
    const found: PageElement[] = []
    // An explicit stack: a page chooses how deep its tree is.
    const pending: { node: AXNode; depth: number; inside: string }[] = [{ node: root, depth: 0, inside: '' }]
    for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
      const { node, depth, inside } = item
      const element = this.describe(tab, node, depth)
      const shown = !node.ignored && isShown(element, options.filter, inside)
      if (shown) found.push(element)
      const childDepth = shown ? depth + 1 : depth
      if (childDepth > options.depth) continue
      const children = (node.childIds ?? []).flatMap(id => byId.get(id) ?? [])
      for (const child of children.reverse()) pending.push({ node: child, depth: childDepth, inside: shown ? element.name : inside })
    }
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
    const { root } = await this.tabs.send(tab, 'DOM.getDocument', { depth: 0 }, signal) as { root: { nodeId: number } }
    const { nodeIds } = await this.tabs.send(tab, 'DOM.querySelectorAll', { nodeId: root.nodeId, selector: options.query }, signal) as { nodeIds: number[] }
    const found: PageElement[] = []
    for (const nodeId of nodeIds.slice(0, options.limit)) {
      const { nodes } = await this.tabs.send(tab, 'Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false }, signal) as { nodes: AXNode[] }
      const { node } = await this.tabs.send(tab, 'DOM.describeNode', { nodeId }, signal) as { node: { backendNodeId: number; nodeName: string } }
      const described = this.describe(tab, { nodeId: '', ignored: false, ...nodes[0], backendDOMNodeId: node.backendNodeId }, 0)
      found.push(PLAIN_ROLES.has(described.role) ? { ...described, role: node.nodeName.toLowerCase() } : described)
    }
    return found
  }

  /**
   * Read the page's visible text, preferring its main part.
   * @param tab - open tab.
   * @param signal - cancellation.
   * @returns the complete text; the caller bounds it.
   */
  async text(tab: Tab, signal?: AbortSignal): Promise<string> {
    const { result } = await this.tabs.send(tab, 'Runtime.evaluate', { expression: PAGE_TEXT, returnByValue: true }, signal) as { result: { value?: unknown } }
    return typeof result.value === 'string' ? result.value : ''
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
    const backendNodeId = this.table(tab).resolve(tab, ref)
    const objectId = await this.tabs.send(tab, 'DOM.resolveNode', { backendNodeId }, signal)
      .then(answer => (answer.object as { objectId: string }).objectId, (error: unknown) => { throw nodeFailure(ref, error) })
    try {
      const { result, exceptionDetails } = await this.tabs.send(tab, 'Runtime.callFunctionOn', {
        objectId, functionDeclaration: FILL, arguments: [{ value }, { value: submit }], returnByValue: true, userGesture: true,
      }, signal) as { result: { value?: { problem: string; page?: string } }; exceptionDetails?: { text: string } }
      if (exceptionDetails !== undefined) throw pageTextError(`${ref} could not be filled, because a script of the page failed.`, 'CDP_FAILED', exceptionDetails.text)
      if (result.value !== undefined) {
        const { problem, page } = result.value
        throw page === undefined ? new BrowserError(`${ref} ${problem}`, 'CDP_FAILED') : pageTextError(`${ref} ${problem}`, 'CDP_FAILED', page)
      }
    } finally {
      // The document can be gone after a submit; the browser then frees the object itself.
      await this.tabs.send(tab, 'Runtime.releaseObject', { objectId }).catch(() => {})
    }
    await this.settle(tab, signal)
  }

  /**
   * Choose files in a file field.
   * @param tab - open tab.
   * @param ref - the field.
   * @param paths - files the browser may read.
   * @param signal - cancellation.
   * @throws {BrowserError} `CDP_FAILED` when the element is not a file field or takes one file only.
   */
  async chooseFiles(tab: Tab, ref: string, paths: readonly string[], signal?: AbortSignal): Promise<void> {
    const backendNodeId = this.table(tab).resolve(tab, ref)
    const { node } = await this.tabs.send(tab, 'DOM.describeNode', { backendNodeId }, signal)
      .catch((error: unknown) => { throw nodeFailure(ref, error) }) as { node: { nodeName: string; attributes?: string[] } }
    const attributes = node.attributes ?? []
    const attribute = (name: string): string | undefined => {
      const at = attributes.findIndex((entry, index) => index % 2 === 0 && entry === name)
      return at === -1 ? undefined : attributes[at + 1]
    }
    if (node.nodeName !== 'INPUT' || attribute('type')?.toLowerCase() !== 'file') throw new BrowserError(`${ref} is not a file field`, 'CDP_FAILED')
    if (paths.length > 1 && attribute('multiple') === undefined) throw new BrowserError(`${ref} takes one file only`, 'CDP_FAILED')
    await this.tabs.send(tab, 'DOM.setFileInputFiles', { backendNodeId, files: paths }, signal)
    await this.settle(tab, signal)
  }

  /**
   * Point at a position or element.
   * @param tab - open tab.
   * @param pointer - action, target, and held modifier keys.
   * @param signal - cancellation. A click that began still releases the button.
   */
  async point(tab: Tab, pointer: PointerAction, signal?: AbortSignal): Promise<void> {
    const at = await this.locate(tab, pointer.target, signal)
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
    const start = await this.locate(tab, from, signal, false)
    const end = await this.locate(tab, to, signal, false)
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
    // `timeout` ends a busy loop inside the page; the command deadline ends the wait for a promise.
    const last = await answer('Runtime.evaluate', { expression: code, replMode: true, awaitPromise: true, timeout: timeoutMs })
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

  /** Give the page a moment to react, and a navigation it started a chance to finish. */
  private async settle(tab: Tab, signal?: AbortSignal): Promise<void> {
    const { generation } = tab
    await sleep(100, undefined, { signal })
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

  private async tree(tab: Tab, signal?: AbortSignal): Promise<AXNode[]> {
    return (await this.tabs.send(tab, 'Accessibility.getFullAXTree', {}, signal)).nodes as AXNode[]
  }

  private describe(tab: Tab, node: AXNode, depth: number): PageElement {
    const role = label(node.role)
    const value = label(node.value)
    const state = [
      ...value === '' ? [] : [`value=${JSON.stringify(value)}`],
      ...(node.properties ?? []).flatMap(({ name, value: { value: setting } }) => {
        if (!STATES.has(name) || setting === false || setting === 'false') return []
        return [setting === true ? name : `${name}=${String(setting)}`]
      }),
    ]
    const ref = node.backendDOMNodeId === undefined || role === 'StaticText' ? {} : { ref: this.table(tab).assign(tab, node.backendDOMNodeId) }
    return { ...ref, role, name: label(node.name), state, depth }
  }

  private async locate(tab: Tab, target: PageTarget, signal?: AbortSignal, scroll = true): Promise<{ x: number; y: number }> {
    const { width, height } = tab.viewport
    if ('x' in target) {
      if (target.x >= 0 && target.y >= 0 && target.x < width && target.y < height) return { x: target.x, y: target.y }
      throw new BrowserError(`(${target.x}, ${target.y}) is outside the page area of ${width}x${height}.`, 'COORDINATE_OUT_OF_BOUNDS')
    }
    const backendNodeId = this.table(tab).resolve(tab, target.ref)
    let quads: number[][]
    try {
      if (scroll) await this.tabs.send(tab, 'DOM.scrollIntoViewIfNeeded', { backendNodeId }, signal)
      const answer = await this.tabs.send(tab, 'DOM.getContentQuads', { backendNodeId }, signal)
      quads = answer.quads as number[][]
    } catch (error) {
      throw nodeFailure(target.ref, error)
    }
    for (const quad of quads) {
      const xs = quad.filter((_, index) => index % 2 === 0)
      const ys = quad.filter((_, index) => index % 2 === 1)
      const [left, right] = [Math.max(0, Math.min(...xs)), Math.min(width, Math.max(...xs))]
      const [top, bottom] = [Math.max(0, Math.min(...ys)), Math.min(height, Math.max(...ys))]
      if (right - left >= 1 && bottom - top >= 1) return { x: (left + right) / 2, y: (top + bottom) / 2 }
    }
    throw new BrowserError(`The element ${target.ref} is not visible on the page.`, 'CDP_FAILED')
  }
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
