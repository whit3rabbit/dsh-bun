/**
 * Check a runtime archive as a user receives it: unpack it into an empty directory, load the image library, start the
 * Web UI, open a terminal through the API that the sidebar uses, and compare the size that a program in it sees with the
 * size of the pane.
 *
 * Usage: `bun scripts/verify-runtime-archive.ts <archive>`, with an archive that this machine can run.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { TerminalFrame, TerminalInput } from '../packages/api/terminal-controller/src/types.ts'
import { parseRemoteStreamServerMessage, REMOTE_STREAM_MUX_PATH, type RemoteStreamClientMessage } from '../packages/api/gateway/src/stream-protocol.ts'

const windows = process.platform === 'win32'
const TIMEOUT_MS = 30_000

/** Wait for `read` to return a value, or fail with what `context` holds by then. */
async function until<T>(what: string, read: () => T | undefined, context: () => string): Promise<T> {
  const deadline = Date.now() + TIMEOUT_MS
  while (Date.now() < deadline) {
    const value = read()
    if (value !== undefined) return value
    await Bun.sleep(50)
  }
  throw new Error(`${what} did not happen:\n${context().replace(/token=\S+/gu, 'token=…')}`)
}

async function checkTerminal(url: string): Promise<void> {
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

/** Load Sharp's native library by path, because the executable does not read the `exports` of a package. */
function checkImages(root: string, executable: string): void {
  const script = 'require(require("node:path").join(process.argv.at(-1), `sharp-${process.platform}-${process.arch}`, "sharp.node")).format()'
  // BUN_BE_BUN runs the script in the Bun inside the executable, which has the architecture of the archive.
  const { status, stderr } = spawnSync(executable, ['-e', script, join(root, 'node_modules/@img')], { cwd: root, encoding: 'utf8', env: { ...process.env, BUN_BE_BUN: '1' } })
  if (status !== 0) throw new Error(`The image library does not load:\n${stderr}`)
}

const archive = process.argv[2]
if (archive === undefined) throw new Error('usage: bun scripts/verify-runtime-archive.ts <archive>')
const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-runtime-check-')))
try {
  // Unpacked from its own directory, because the tar in Git for Windows takes `C:` for the name of a remote host.
  copyFileSync(resolve(archive), join(root, basename(archive)))
  const { status } = spawnSync('tar', ['-xzf', basename(archive)], { cwd: root, stdio: 'inherit' })
  if (status !== 0) throw new Error(`tar exited with ${String(status)}`)
  const home = join(root, 'home')
  mkdirSync(home)
  const env: Record<string, string | undefined> = { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', NODE_PATH: undefined }
  // Not the tester's shell, whose settings could print something else.
  if (!windows) Object.assign(env, { SHELL: '/bin/sh', HOME: home })
  const executable = join(root, windows ? 'dsh.exe' : 'dsh')
  checkImages(root, executable)
  const server = Bun.spawn([executable, 'web', '--no-open', '--port', '0'], { cwd: home, env, stdout: 'pipe', stderr: 'pipe' })
  let output = ''
  for (const stream of [server.stdout, server.stderr]) {
    const decoder = new TextDecoder()
    void (async () => { for await (const chunk of stream) output += decoder.decode(chunk, { stream: true }) })()
  }
  try {
    const url = await until('Starting the Web UI', () => {
      if (server.exitCode !== null) throw new Error(`dsh exited with ${server.exitCode}:\n${output}`)
      return /dsh web:\s*(http\S+)(?=\s)/u.exec(output)?.[1]
    }, () => output)
    await checkTerminal(url)
    console.log(`${basename(archive)} loads images and opens a terminal, and programs in it see its size`)
  } finally {
    server.kill()
    await server.exited
  }
} finally {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch (error) {
    // Windows can keep the directory busy after the server ends. That says nothing about the archive, and an error
    // thrown here would replace the result of the check.
    console.warn(`Could not remove ${root}: ${String(error)}`)
  }
}
