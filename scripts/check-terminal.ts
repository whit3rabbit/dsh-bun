/**
 * Terminal check shared by the scripts that test built executables.
 * @module
 */
import type { TerminalFrame, TerminalInput } from '../packages/api/terminal-controller/src/types.ts'
import { parseRemoteStreamServerMessage, REMOTE_STREAM_MUX_PATH, type RemoteStreamClientMessage } from '../packages/api/gateway/src/stream-protocol.ts'

const windows = process.platform === 'win32'
const TIMEOUT_MS = 30_000

/**
 * Wait for `read` to return a value.
 * @param what - what is awaited, for the error.
 * @param read - returns `undefined` until the value exists.
 * @param context - text for the error.
 * @returns the value.
 * @throws with `context` after 30 seconds.
 */
export async function until<T>(what: string, read: () => T | undefined, context: () => string): Promise<T> {
  const deadline = Date.now() + TIMEOUT_MS
  while (Date.now() < deadline) {
    const value = read()
    if (value !== undefined) return value
    await Bun.sleep(50)
  }
  throw new Error(`${what} did not happen:\n${context().replace(/token=\S+/gu, 'token=…')}`)
}

/**
 * Open a terminal through the API that the sidebar uses, and compare the size that a program in it sees with the size
 * of the pane.
 * @param url - address of the Web UI with its token.
 * @throws when the terminal does not open or a program sees another size.
 */
export async function checkTerminal(url: string): Promise<void> {
  const { origin } = new URL(url)
  const login = await fetch(url, { redirect: 'manual' })
  const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const call = async <T>(method: string, args: Record<string, unknown>): Promise<T> => {
    const response = await fetch(`${origin}/api/${method}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: method, method, payload: { args } }),
    })
    const text = await response.text()
    const { result } = (response.ok ? JSON.parse(text) : {}) as { result?: { ok: boolean; value: T } }
    if (result?.ok !== true) throw new Error(`${method} answered HTTP ${response.status}: ${text}`)
    return result.value
  }

  const { sessionId } = await call<{ sessionId: string }>('session/create', { request: {} })
  await call('terminal/create', { agentId: sessionId, request: { id: 'check', cols: 101, rows: 37 } })

  // The browser type of WebSocket, which wins here, has no headers.
  const Socket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket
  const socket = new Socket(origin.replace('http', 'ws') + REMOTE_STREAM_MUX_PATH, { headers: { cookie, origin } })
  const send = (message: RemoteStreamClientMessage): void => { socket.send(JSON.stringify(message)) }
  let screen = ''
  let failure: string | undefined
  let attached = false
  socket.onmessage = ({ data }) => {
    const message = parseRemoteStreamServerMessage(String(data))
    if (message.type === 'error') failure = message.error.message
    if (message.type !== 'item') return
    const frame = message.value as TerminalFrame
    if (frame.type === 'snapshot') { attached = true; screen += frame.screen }
    if (frame.type === 'output') screen += frame.data
  }
  socket.onclose = ({ code }) => { failure ??= `the connection closed with ${code}` }
  try {
    await until('Connecting', () => socket.readyState === WebSocket.OPEN || undefined, () => String(failure))
    send({ type: 'open', streamId: 'check', endpoint: 'terminal/attach', payload: { args: { agentId: sessionId, id: 'check' } } })
    await until('Attaching to the terminal', () => attached || undefined, () => String(failure))

    let sequence = 0
    const input = (value: { type: 'write'; data: string; typed: true } | { type: 'resize'; cols: number; rows: number }): void => {
      send({ type: 'item', streamId: 'check', value: { ...value, sequence: ++sequence } satisfies TerminalInput })
    }
    const expectSize = async (cols: number, rows: number): Promise<void> => {
      screen = ''
      input({ type: 'write', data: windows ? 'mode con\r' : 'stty size\r', typed: true })
      const wanted = windows ? [new RegExp(`Lines:\\s+${rows}\\b`, 'u'), new RegExp(`Columns:\\s+${cols}\\b`, 'u')] : [new RegExp(`\\b${rows} ${cols}\\b`, 'u')]
      await until(`A program seeing ${cols}x${rows}`, () => {
        const text = Bun.stripANSI(screen)
        return wanted.every(pattern => pattern.test(text)) || undefined
      }, () => `${String(failure)}\n${Bun.stripANSI(screen)}`)
    }
    await expectSize(101, 37)
    input({ type: 'resize', cols: 120, rows: 41 })
    await expectSize(120, 41)
  } finally {
    socket.close()
  }
}
