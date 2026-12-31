/** The socket that shows a tab to the owner's windows. @module */

import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { WebSocketServer, type RawData } from 'ws'
import { parseViewerMessage, sendInput } from './live-view.ts'
import type { BrowserSessions } from './sessions.ts'
import { BROWSER_VIEW_GONE, BROWSER_VIEW_PATH } from './types.ts'

/** Input is small; the longest message is pasted text. */
const MAX_MESSAGE_BYTES = 1024 * 1024

/**
 * Serve pictures and input of tabs. Only the owner may connect, because a viewer controls the page.
 * @param ctx - context providing the web server.
 * @param sessions - browsers to show.
 */
export function registerViewRoute(ctx: Context, sessions: BrowserSessions): void {
  ctx.effect(function* () {
    const server = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false })
    yield () => {
      for (const socket of server.clients) socket.terminate()
      server.close()
    }
    yield ctx.webServer.registerUpgrade({
      path: BROWSER_VIEW_PATH,
      auth: 'required',
      handler: (req: IncomingMessage, socket: Duplex, head: Buffer, peer) => {
        if (peer?.principal.kind !== 'owner') {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n')
          return
        }
        const query = new URL(req.url ?? '/', 'http://browser.invalid').searchParams
        server.handleUpgrade(req, socket, head, (viewer) => {
          viewer.on('error', () => { viewer.terminate() })
          const signOut = (): void => { viewer.terminate() }
          peer.signal.addEventListener('abort', signOut, { once: true })
          const sessionId = brandString<SessionId>(query.get('session') ?? '')
          const shown = sessions.show(sessionId, query.get('tab') ?? '', (picture) => {
            if (viewer.readyState === viewer.OPEN) viewer.send(picture)
          })
          if (shown === undefined) {
            viewer.close(BROWSER_VIEW_GONE)
            return
          }
          const { tabs, tab, place } = shown
          const off = sessions.watch(sessionId, () => {
            if (sessions.peek(sessionId)?.tabs !== tabs || !tabs.has(tab)) viewer.close(BROWSER_VIEW_GONE)
          })
          viewer.on('message', (data: RawData) => {
            const message = parseViewerMessage((Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer)).toString('utf8'))
            if (message === undefined) viewer.close(1003)
            else if (message.type === 'ready') place.ready()
            else sendInput(tabs, tab, message)
          })
          viewer.on('close', () => {
            peer.signal.removeEventListener('abort', signOut)
            off()
            place.leave()
          })
        })
      },
    })
  }, 'browser-cdp.view')
}
