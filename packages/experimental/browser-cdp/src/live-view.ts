/** Pictures of a tab for people who watch it, and their input. @module */

import z from '@deepseek-ai/schemastery'
import { editingCommands } from './keys.ts'
import type { BrowserTabs, Tab } from './tabs.ts'
import type { BrowserViewerMessage } from './types.ts'

const finite = () => z.number().default(0)

const Message = z.union([
  z.object({ type: z.const('ready').required() }),
  z.object({
    type: z.const('mouse').required(),
    event: z.union(['move', 'down', 'up', 'wheel'] as const).required(),
    x: z.number().required(), y: z.number().required(),
    button: z.union(['none', 'left', 'middle', 'right'] as const).default('none'),
    buttons: finite(), clicks: finite(), modifiers: finite(), deltaX: finite(), deltaY: finite(),
  }),
  z.object({
    type: z.const('key').required(),
    event: z.union(['down', 'up'] as const).required(),
    key: z.string().required(), code: z.string().default(''), keyCode: finite(), modifiers: finite(), text: z.string().default(''),
  }),
  z.object({ type: z.const('text').required(), text: z.string().required() }),
])

/**
 * Read one message of a viewer.
 * @param text - JSON the viewer sent.
 * @returns the message, or undefined when it is not one.
 */
export function parseViewerMessage(text: string): BrowserViewerMessage | undefined {
  try {
    const value: unknown = JSON.parse(text)
    // The schema lets null through.
    return value === null ? undefined : Message(value)
  } catch (_invalid) {
    // Neither JSON nor a known message: the viewer is not ours, and nothing in it is worth reporting.
    return undefined
  }
}

/** One person's place in a {@link Screencast}. */
export interface Viewer {
  /** The last picture was drawn. */
  ready(): void
  /** Stop watching. */
  leave(): void
}

interface Watcher {
  readonly send: (picture: Buffer) => void
  idle: boolean
  /** A newer picture arrived while the last one was being drawn. */
  behind: boolean
}

/** Delays between retries when a page has not answered `startScreencast` yet. */
const RETRY_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000] as const

/**
 * Pictures of one tab. Chromium sends the next one only after this one is acknowledged, which happens when any viewer
 * has drawn it. A slower viewer skips to the newest, so nothing queues.
 */
export class Screencast {
  private readonly watchers = new Set<Watcher>()
  private last: Buffer | undefined
  private unacknowledged: number | undefined
  private off: (() => void) | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private retries = 0
  private started = false

  /**
   * @param tabs - owner of the tab.
   * @param tab - tab to show.
   * @param quality - JPEG quality, 1 to 100.
   */
  constructor(private readonly tabs: BrowserTabs, private readonly tab: Tab, private readonly quality: number) {}

  /**
   * Start watching. The newest picture is sent at once, because a page that does not change sends no other.
   * @param send - receives each JPEG picture.
   * @returns the viewer's place.
   */
  join(send: (picture: Buffer) => void): Viewer {
    const watcher: Watcher = { send, idle: true, behind: false }
    this.watchers.add(watcher)
    if (this.watchers.size === 1) this.start()
    else if (this.last !== undefined) this.show(watcher, this.last)
    return {
      ready: () => {
        if (!this.watchers.has(watcher)) return
        watcher.idle = true
        if (watcher.behind && this.last !== undefined) this.show(watcher, this.last)
        this.acknowledge()
      },
      leave: () => {
        if (!this.watchers.delete(watcher)) return
        if (this.watchers.size === 0) this.stop()
        else this.acknowledge()
      },
    }
  }

  private show(watcher: Watcher, picture: Buffer): void {
    watcher.idle = false
    watcher.behind = false
    watcher.send(picture)
  }

  private start(): void {
    this.retries = 0
    this.started = false
    this.off = this.tabs.onEvent(this.tab, (method, params) => {
      if (method === 'Page.frameNavigated') {
        if ((params.frame as { parentId?: string }).parentId === undefined) {
          this.retries = 0
          this.request()
        }
        return
      }
      if (method !== 'Page.screencastFrame') return
      clearTimeout(this.retry)
      this.retries = 0
      const picture = Buffer.from(String(params.data), 'base64')
      this.last = picture
      this.unacknowledged = Number(params.sessionId)
      for (const watcher of this.watchers) {
        if (watcher.idle) this.show(watcher, picture)
        else watcher.behind = true
      }
    })
    this.request()
  }

  /**
   * Ask for pictures with capped exponential backoff until one arrives. A request made while the page is being
   * replaced can be lost without an error, and a page that does not change would then stay blank.
   */
  private request(): void {
    clearTimeout(this.retry)
    this.unacknowledged = undefined
    if (this.started) this.command('Page.stopScreencast')
    this.started = true
    this.command('Page.startScreencast', { format: 'jpeg', quality: this.quality })
    const delay = RETRY_DELAYS_MS[this.retries]
    if (delay !== undefined) {
      this.retries++
      this.retry = setTimeout(() => { this.request() }, delay)
    }
  }

  private stop(): void {
    clearTimeout(this.retry)
    this.off?.()
    this.off = undefined
    this.last = undefined
    this.unacknowledged = undefined
    this.retries = 0
    this.started = false
    this.command('Page.stopScreencast')
  }

  private acknowledge(): void {
    if (this.unacknowledged === undefined) return
    this.command('Page.screencastFrameAck', { sessionId: this.unacknowledged })
    this.unacknowledged = undefined
  }

  private command(method: string, params: Record<string, unknown> = {}): void {
    // The tab can close at any moment, which its viewers learn from the tab list.
    this.tabs.send(this.tab, method, params).catch(() => {})
  }
}

/**
 * Pass a viewer's input to the page. It does not wait for the agent's running call, so a person can always step in.
 * @param tabs - owner of the tab.
 * @param tab - watched tab.
 * @param message - input; `ready` does nothing here.
 */
export function sendInput(tabs: BrowserTabs, tab: Tab, message: BrowserViewerMessage): void {
  const command = (method: string, params: Record<string, unknown>): void => {
    // The page can close under the pointer.
    tabs.send(tab, method, params).catch(() => {})
  }
  const starts = message.type === 'text' || (message.type !== 'ready' && message.event === 'down')
  // Chromium would keep such input and replay it after the dialog. A button or key that is held must still be let go.
  if (starts && tab.openDialog !== undefined) return
  if (starts) tabs.allowDialogQuestions()
  switch (message.type) {
    case 'ready':
      return
    case 'mouse': {
      const { event, button, buttons, clicks, modifiers, deltaX, deltaY } = message
      const type = { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased', wheel: 'mouseWheel' }[event]
      command('Input.dispatchMouseEvent', {
        type, modifiers, buttons,
        x: Math.min(Math.max(message.x, 0), tab.viewport.width - 1),
        y: Math.min(Math.max(message.y, 0), tab.viewport.height - 1),
        button: event === 'wheel' ? 'none' : button,
        ...event === 'wheel' ? { deltaX, deltaY } : { clickCount: clicks },
      })
      return
    }
    case 'key': {
      const { event, key, code, keyCode: windowsVirtualKeyCode, modifiers, text } = message
      const down = text === '' ? 'rawKeyDown' : 'keyDown'
      const type = event === 'up' ? 'keyUp' : down
      command('Input.dispatchKeyEvent', {
        type, key, code, windowsVirtualKeyCode, modifiers,
        ...type === 'keyDown' ? { text } : {}, ...event === 'down' ? { commands: editingCommands(key, modifiers) } : {},
      })
      return
    }
    case 'text':
      command('Input.insertText', { text: message.text })
  }
}
