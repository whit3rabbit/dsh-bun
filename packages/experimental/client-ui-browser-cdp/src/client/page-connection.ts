/** The socket that carries one tab's pictures and a person's input. */

import type { BROWSER_VIEW_GONE, BROWSER_VIEW_PATH } from '@deepseek-ai/dsh-browser-cdp/types'
import type { BrowserViewerMessage } from '../types.ts'

// A client bundle cannot load another plugin's values; the types keep both sides equal.
const VIEW_PATH: typeof BROWSER_VIEW_PATH = '/api/browser.view'
const GONE: typeof BROWSER_VIEW_GONE = 4404

const RETRY_MS = 1_000

/**
 * Address of a tab's socket, on the same Host as the page's other connections.
 * @param sessionId - Session that owns the browser.
 * @param tabId - tab to show.
 * @returns the WebSocket address.
 */
export function pageAddress(sessionId: string, tabId: string): string {
  // A shell that serves the Host from another origin names it here.
  const globals = globalThis as { __DSH_TRANSPORT__?: { streamBaseUrl?: string } }
  const url = new URL(VIEW_PATH.slice(1), globals.__DSH_TRANSPORT__?.streamBaseUrl ?? document.baseURI)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.search = new URLSearchParams({ session: sessionId, tab: tabId }).toString()
  return url.href
}

/** Receiver of a tab's pictures. */
export interface PageReceiver {
  /** Draw a picture and return whether it reached the canvas. The caller releases the picture. */
  draw(picture: ImageBitmap): boolean
  /** The first picture was drawn, or was lost and is being tried again. */
  connected(live: boolean): void
}

/** An open connection. */
export interface PageConnection {
  /** Send input; it is dropped until a picture from this connection is visible, because a late click could hit something else. */
  send(message: BrowserViewerMessage): void
  close(): void
}

/**
 * Connect to a tab, again after each loss until the tab is gone or the caller closes.
 * @param address - from {@link pageAddress}.
 * @param receiver - pictures and connection state.
 * @returns the connection.
 */
export function connectPage(address: string, receiver: PageReceiver): PageConnection {
  let socket: WebSocket | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let live = false
  const send = (message: BrowserViewerMessage): void => {
    if (!closed && live && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
  }
  const show = async (current: WebSocket, data: Blob): Promise<void> => {
    // One unreadable picture is skipped; asking for the next one keeps the view going.
    const picture = await createImageBitmap(data).catch(() => undefined)
    try {
      if (closed || socket !== current || current.readyState !== WebSocket.OPEN) return
      if (picture !== undefined && receiver.draw(picture) && !live) {
        live = true
        receiver.connected(true)
      }
      // A damaged first picture still needs an acknowledgement to unblock the next one.
      current.send(JSON.stringify({ type: 'ready' }))
    } finally {
      picture?.close()
    }
  }
  const open = (): void => {
    const current = socket = new WebSocket(address)
    current.binaryType = 'blob'
    current.addEventListener('message', (event: MessageEvent<Blob>) => { void show(current, event.data) })
    current.addEventListener('close', ({ code }) => {
      live = false
      if (closed || code === GONE) return
      receiver.connected(false)
      retry = setTimeout(open, RETRY_MS)
    })
  }
  open()
  return {
    send,
    close() {
      closed = true
      clearTimeout(retry)
      socket?.close()
    },
  }
}
