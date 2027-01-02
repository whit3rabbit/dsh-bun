/** Values the Web presentation shares with the Host. Safe to load in a browser. @module */

/** Question id of a site request, which the approval card recognizes. */
export const SITE_ACCESS_QUESTION = 'browser-site-access'

/** Question id of a page's own `confirm` or `prompt` dialog. The approval card shows the first kind. */
export const PAGE_DIALOG_QUESTION = 'browser-page-dialog'

/** Path of the socket that carries one tab's picture and the viewer's input; `session` and `tab` select the tab. */
export const BROWSER_VIEW_PATH = '/api/browser.view'

/** Socket close code: the tab, its browser, or its Session is gone. */
export const BROWSER_VIEW_GONE = 4404

/** One tab as the user interface shows it. */
export interface BrowserTabView {
  readonly id: string
  readonly url: string
  readonly title: string
  readonly loading: boolean
  /** Page area in CSS pixels, which are also the pixels of its picture. */
  readonly width: number
  readonly height: number
  /** The last move to another site that was refused; `code` is a `BrowserErrorCode`. */
  readonly refused?: { readonly url: string; readonly code: string }
}

/** Availability and discovery mode of the built-in browser. */
export interface BrowserStatus {
  readonly available: boolean
  readonly mode: 'auto' | 'executable' | 'cdp'
  /** Detected executable path, configured executable path, or debugging endpoint. */
  readonly target?: string
  /** Why no browser is available, when `available` is false. */
  readonly error?: string
}

/** Result of probing a running browser's debugging endpoint. */
export interface EndpointTestResult {
  readonly ok: boolean
  /** Browser product and version reported by the endpoint. */
  readonly product?: string
  /** Actionable failure message when `ok` is false. */
  readonly error?: string
}

/** The browser of one Session as the user interface shows it. */
export interface BrowserView {
  readonly running: boolean
  /** False when no installed or configured browser was found. Omitted when available or unknown. */
  readonly available?: boolean
  /** Tab used last, by the agent or the user. */
  readonly current?: string
  readonly tabs: readonly BrowserTabView[]
  /** The page or document the agent wrote last, when the user wants to see those; `id` differs for each write. */
  readonly written?: { readonly id: number; readonly path: string }
}

/** An element the user points at. The page controls every text in it. */
export interface BrowserElementView {
  /** Handle the browser tools take. */
  readonly ref: string
  readonly role: string
  readonly name: string
  readonly tag: string
  /** Selector that matches only this element in its document, or empty when none is short enough. */
  readonly selector: string
  /** Address of the embedded document it is in. */
  readonly frame?: string
  /** Its visible part in CSS pixels of the page area. */
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
}

/** What a viewer sends over the socket. Positions are CSS pixels of the page area. */
export type BrowserViewerMessage =
  /** The last picture was drawn, so the next one may be sent. */
  | { readonly type: 'ready' }
  | {
    readonly type: 'mouse'
    readonly event: 'move' | 'down' | 'up' | 'wheel'
    readonly x: number
    readonly y: number
    readonly button: 'none' | 'left' | 'middle' | 'right'
    /** Held buttons as in `MouseEvent.buttons`. */
    readonly buttons: number
    readonly clicks: number
    readonly modifiers: number
    readonly deltaX: number
    readonly deltaY: number
  }
  | {
    readonly type: 'key'
    readonly event: 'down' | 'up'
    readonly key: string
    readonly code: string
    readonly keyCode: number
    /** Alt 1, Control 2, Meta 4, Shift 8. */
    readonly modifiers: number
    /** Text the key inserts, or empty. */
    readonly text: string
  }
  /** Pasted or composed text. */
  | { readonly type: 'text'; readonly text: string }
