/** Real SDK probe ownership, failed negotiation recovery, and subprocess quiescence. */
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { StreamableHTTPClientTransport, type Transport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { startConnection, resolveReconnectPolicy } from '../src/connection.ts'
import { McpStatusCell } from '../src/status.ts'
import { McpStdioTransport } from '../src/stdio-transport.ts'
import { Config } from '../src/index.ts'

const { mockTransport } = vi.hoisted(() => ({ mockTransport: vi.fn<() => Transport>() }))
vi.mock('../src/transport.ts', () => ({ createTransport: mockTransport }))

const config = Config({
  transport: 'stdio', serverName: 'fixture', command: 'fixture', args: [], env: {}, cwd: '',
  toolCallTimeoutMs: 60_000, startupTimeoutMs: 30_000, failOnStartupError: false,
})
const fixture = fileURLToPath(new URL('./fixtures/negotiation-lifecycle.mjs', import.meta.url))

async function connection(factory: () => Transport, retry: boolean) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(PersistedSessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  const errors: string[] = []
  const warns: string[] = []
  ctx.logger.error = (message: unknown) => { errors.push(String(message)) }
  ctx.logger.warn = (message: unknown) => { warns.push(String(message)) }
  const transports: Transport[] = []
  mockTransport.mockImplementation(() => {
    const transport = factory()
    transports.push(transport)
    return transport
  })
  const status = new McpStatusCell(() => {})
  const handle = startConnection(ctx, config, resolveReconnectPolicy({
    enabled: retry, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 3,
  }, 'fixture'), status)
  onTestFinished(async () => {
    await handle.dispose()
  })
  return { ...handle, errors, warns, transports, status }
}

/** Start the fixture with `modes`, behind a shell that stays its parent when `wrapped`. */
async function stdioFixture(modes: string[] = [], wrapped = false) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-mcp-negotiation-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const eventsPath = join(root, 'events.jsonl')
  const releasePath = join(root, 'release')
  await writeFile(eventsPath, '')
  const events = async (): Promise<{ event: string; pid: number; previousAlive?: boolean }[]> => (await readFile(eventsPath, 'utf8'))
    .split('\n').filter(Boolean).map(line => JSON.parse(line) as { event: string; pid: number; previousAlive?: boolean })
  const argv = [process.execPath, fixture, eventsPath, releasePath, ...modes]
  const handle = await connection(() => new McpStdioTransport({
    // The command after `"$@"` stops the shell from replacing itself with the server.
    ...wrapped ? { command: '/bin/sh', args: ['-c', '"$@"; exit $?', 'sh', ...argv] } : { command: argv[0]!, args: argv.slice(1) },
    env: {},
  }), false)
  return { handle, events, release: () => writeFile(releasePath, '') }
}

function expectEnded(pid: number): void {
  expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
}

describe('SDK negotiation lifecycle', () => {
  it('reaps the probe before starting the serving process', async () => {
    const { handle, events, release } = await stdioFixture()
    await release()
    expect(await handle.ready).toEqual({})
    const observed = await events()
    const starts = observed.filter(item => item.event === 'start')
    expect(starts).toHaveLength(2)
    expect(starts[1]!.previousAlive).toBe(false)
    await handle.dispose()
    for (const item of starts) expectEnded(item.pid)
  })

  // A shell wrapper needs a POSIX shell.
  it.skipIf(process.platform === 'win32').each([
    ['its input ends', ['ignore-end']],
    ['its input ends and SIGTERM', ['ignore-end', 'ignore-term']],
  ])('ends a server behind a shell wrapper that keeps running after %s', async (_reason, modes) => {
    const { handle, events, release } = await stdioFixture(modes, true)
    await release()
    expect(await handle.ready).toEqual({})
    const starts = (await events()).filter(item => item.event === 'start')
    expect(starts).toHaveLength(2)
    // The temporary process of the negotiation has the same wrapper.
    expect(starts[1]!.previousAlive).toBe(false)
    await handle.dispose()
    for (const item of starts) expectEnded(item.pid)
    expect(handle.status.closure()).toEqual({ closeConfirmed: true })
  }, 20_000)

  it('ends a helper that outlives the server that started it', async () => {
    const { handle, events, release } = await stdioFixture(['helper'])
    await release()
    expect(await handle.ready).toEqual({})
    const helpers = (await events()).filter(item => item.event === 'helper')
    expect(helpers).toHaveLength(2)
    await handle.dispose()
    for (const item of helpers) expectEnded(item.pid)
  }, 20_000)

  it.skipIf(process.platform === 'win32')('ends a server that its wrapper starts while it closes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-mcp-late-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const file = join(root, 'pid')
    const transport = new McpStdioTransport({
      command: '/bin/sh', env: {},
      args: ['-c', 'read line; "$@"; exit $?', 'sh', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(file)}, String(process.pid)); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)`],
    })
    await transport.start()
    await transport.close()
    expectEnded(Number(await readFile(file, 'utf8')))
  }, 20_000)

  it.skipIf(process.platform === 'win32')('does not touch a process that has the PID of a server that exited', async () => {
    const other = spawn('/bin/sh', ['-c', 'sleep 30; exit $?'], { stdio: 'ignore' })
    onTestFinished(() => { other.kill('SIGKILL') })
    await once(other, 'spawn')
    const children = (): string => spawnSync('/bin/ps', ['-axo', 'pid=,ppid=']).stdout.toString().split('\n')
      .map(line => line.trim().split(/\s+/)).find(([, parent]) => parent === String(other.pid))?.[0] ?? ''
    await expect.poll(children).not.toBe('')
    const child = Number(children())
    onTestFinished(() => { try { process.kill(child, 'SIGKILL') } catch { /* It ended. */ } })
    // The helper keeps the pipes, so the SDK still reports the server as its process.
    const transport = new McpStdioTransport({ command: '/bin/sh', args: ['-c', 'sleep 3 & exit 0'], env: {} })
    await transport.start()
    await delay(300)
    vi.spyOn(transport, 'pid', 'get').mockReturnValue(other.pid!)
    await transport.close()
    expect(() => process.kill(child, 0)).not.toThrow()
  }, 20_000)

  it('disposes during a probe without starting or retaining a serving process', async () => {
    const { handle, events, release } = await stdioFixture()
    await vi.waitFor(async () => {
      expect((await events()).some(item => item.event === 'server/discover')).toBe(true)
    }, { timeout: 15_000 })
    const disposing = handle.dispose()
    await release()
    await disposing
    const starts = (await events()).filter(item => item.event === 'start')
    expect(starts).toHaveLength(1)
    for (const item of starts) expectEnded(item.pid)
    expect(handle.errors).toEqual([])
  })

  it('retries failed HTTP probes without waiting for a Client close event', async () => {
    let requests = 0
    const server = createServer((_request, response) => {
      requests += 1
      response.writeHead(503)
      response.end('temporary failure')
    })
    onTestFinished(async () => {
      server.closeAllConnections()
      const closed: PromiseWithResolvers<void> = Promise.withResolvers()
      server.close((error) => {
        if (error) closed.reject(error)
        else closed.resolve()
      })
      await closed.promise
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('HTTP fixture did not bind a TCP address')
    const url = new URL(`http://127.0.0.1:${address.port}/mcp`)
    const handle = await connection(() => new StreamableHTTPClientTransport(url), true)
    expect((await handle.ready).error).toBeDefined()
    expect(handle.errors).toEqual([])
    await vi.waitFor(() => { expect(handle.errors.some(line => line.includes('giving up after 3'))).toBe(true) })
    expect(requests).toBe(4)
    expect(handle.warns.filter(line => line.includes('connection failed; retrying'))).toHaveLength(3)
  })

  it('retries failed stdio probes when no child could be spawned', async () => {
    const handle = await connection(() => new StdioClientTransport({
      command: join(fixture, 'missing-command'), env: {},
    }), true)
    expect((await handle.ready).error).toBeDefined()
    expect(handle.errors).toEqual([])
    await vi.waitFor(() => { expect(handle.errors.some(line => line.includes('giving up after 3'))).toBe(true) })
    expect(handle.transports).toHaveLength(4)
    expect(handle.warns.filter(line => line.includes('connection failed; retrying'))).toHaveLength(3)
  })

  it('stops retries when a failed probe cannot confirm transport cleanup', async () => {
    vi.useFakeTimers()
    try {
      const close = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('SDK shutdown failed'))
      const handle = await connection(() => ({
        start: () => Promise.reject(new Error('probe failed')),
        send: () => Promise.resolve(),
        close,
      }), true)
      await vi.advanceTimersByTimeAsync(config.closeTimeoutMs)
      expect((await handle.ready).error).toBeDefined()
      expect(handle.status.current()).toEqual({
        state: 'failed', reason: 'unclosed-generation', lastError: 'Error: SDK shutdown failed',
      })
      expect(handle.status.closure()).toEqual({ closeConfirmed: false, cleanupError: 'Error: SDK shutdown failed' })
      expect(handle.warns.some(line => line.includes('connection failed; retrying'))).toBe(false)
      expect(handle.transports).toHaveLength(1)
      expect(close).toHaveBeenCalledTimes(1)
      await handle.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
