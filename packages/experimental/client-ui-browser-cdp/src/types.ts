/** Remote failures of the built-in browser's panel. */

export type { BrowserTabView, BrowserView, BrowserViewerMessage } from '@deepseek-ai/dsh-browser-cdp/types'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The browser refused or failed an operation; `reason` is its `BrowserErrorCode`. */
    'browserUi/failed': { reason: string }
  }
}
