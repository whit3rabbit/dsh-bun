/** What the browser panel is given: one Session's browser and the operations on it. */

import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BrowserElementView, BrowserStatus, BrowserTabView } from '../types.ts'
import type { BrowserSnapshot } from './source.ts'

/** Why an operation did not happen. */
export interface BrowserFailure {
  /** `BrowserErrorCode`, `BrowserSessionErrorCode`, or another Remote error code. */
  readonly reason: string
  readonly message: string
}

/** Operations return the failure to show, or undefined. */
export interface BrowserInjected {
  readonly hooks: { readonly browser: HostObservable<BrowserSnapshot> }
  /** Open an empty tab. */
  readonly open: () => Promise<BrowserFailure | undefined>
  /** Open an address in a tab, or in a new one. */
  readonly go: (tabId: string | undefined, url: string) => Promise<BrowserFailure | undefined>
  readonly history: (tabId: string, action: 'back' | 'forward' | 'reload') => Promise<BrowserFailure | undefined>
  readonly close: (tabId: string) => Promise<BrowserFailure | undefined>
  readonly resize: (tabId: string, width: number, height: number) => Promise<BrowserFailure | undefined>
  /** Stop the running browser of this Session without closing the Session. */
  readonly stop: () => Promise<BrowserFailure | undefined>
  /** Navigate to Plugins › Browser › Settings when plugin navigation is available. */
  readonly openSettings?: () => void
  /** Re-run browser detection on the Host and refresh tool registration. */
  readonly redetect?: () => Promise<BrowserStatus | undefined>
  /** Describe the element at a position of the page, or the focused one. Undefined when there is none. */
  readonly describe: (tabId: string, at: { readonly x: number; readonly y: number } | null) => Promise<BrowserElementView | undefined>
  /** Add an element to the message box. Nothing is sent. False when the box takes nothing now. */
  readonly quote: (element: BrowserElementView, tab: Pick<BrowserTabView, 'id' | 'url'>) => boolean
  /** Address of the socket that shows a tab. */
  readonly pageAddress: (tabId: string) => string
}
