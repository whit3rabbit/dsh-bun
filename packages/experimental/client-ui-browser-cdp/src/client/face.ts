/** What the browser panel is given: one Session's browser and the operations on it. */

import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BrowserSnapshot } from './source.ts'

/** Why an operation did not happen. */
export interface BrowserFailure {
  /** `BrowserErrorCode`, or another Remote error code. */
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
  /** Address of the socket that shows a tab. */
  readonly pageAddress: (tabId: string) => string
}
