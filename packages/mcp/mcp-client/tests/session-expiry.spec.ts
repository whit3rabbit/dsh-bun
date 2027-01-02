/** Real SDK recovery after a Streamable HTTP server stops accepting the session it issued, or cannot be reached. */

import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as McpClient from '../src/index.ts'
import { connectionStatusIn } from '../src/status.ts'
import { startHttpMcpFixture } from './http-fixture.ts'

const RECONNECT = { initialDelayMs: 5, maxDelayMs: 40, maxAttempts: 5 }

/** Mount the client on `url`; `ping` calls the fixture's tool, and `states` collects what follows the connection. */
async function connected(url: string, reconnect: McpClient.Config['reconnect'] = RECONNECT) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(PersistedSessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  const fiber = ctx.use(McpClient, McpClient.Config({
    transport: 'streamable-http', serverName: 'demo', url, failOnStartupError: true, reconnect,
  }))
  await fiber
  const states: string[] = []
  connectionStatusIn(fiber)!.onChange((value) => { states.push(value.state) })
  const ping = (id: string) => executeToolFixture(ctx, {
    name: 'mcp__demo__ping', arguments: {}, callId: ToolCallId(id), signal: new AbortController().signal,
  })
  return { ping, states }
}

it.each([
  ['HTTP 404', undefined],
  ['HTTP 200 and a JSON-RPC error', 'Session has expired'],
])('sends the call that meets an expired session again after reconnecting (%s)', async (_answer, expiryAnswer) => {
  const fixture = await startHttpMcpFixture({ sessions: true, ...expiryAnswer === undefined ? {} : { expiryAnswer } })
  onTestFinished(fixture.close)
  const { ping, states } = await connected(fixture.url)
  expect(await ping('before')).toMatchObject({ isError: false })

  fixture.expireSessions()
  // The server refuses the request before the tool runs, so the tool runs once for this call.
  expect(await ping('expired')).toMatchObject({ isError: false })
  expect(states).toEqual(['reconnecting', 'connecting', 'connected'])
  expect(fixture.calls).toEqual(['ping', 'ping'])

  expect(await ping('after')).toMatchObject({ isError: false })
  expect(states).toEqual(['reconnecting', 'connecting', 'connected'])
})

it('reports a tool that says its own session expired, without running it again or reconnecting', async () => {
  const fixture = await startHttpMcpFixture({ sessions: true, toolError: 'Session expired. Please log in again.' })
  onTestFinished(fixture.close)
  const { ping, states } = await connected(fixture.url)
  const results = await Promise.all([ping('one'), ping('two')])
  for (const result of results) expect(JSON.stringify(result)).toContain('log in again')
  expect(fixture.calls).toEqual(['ping', 'ping'])
  expect(states).toEqual([])
})

it.each([
  ['without sessions', false, []],
  // The restarted server does not know the session, so the second attempt meets the recovery above.
  ['with sessions', true, ['reconnecting', 'connecting', 'connected']],
])('sends the call again that meets a restarting server %s', async (_kind, sessions, expected) => {
  const first = await startHttpMcpFixture({ sessions })
  const { ping, states } = await connected(first.url, { initialDelayMs: 1_000, maxDelayMs: 1_000, maxAttempts: 5 })
  expect(await ping('before')).toMatchObject({ isError: false })
  await first.close()
  // Until the client's pooled socket sees the close, a request on it is reset, which does not prove that it never ran.
  await delay(50)

  const pending = ping('restarting')
  await delay(200)
  const second = await startHttpMcpFixture({ sessions, port: Number(new URL(first.url).port) })
  onTestFinished(second.close)
  expect(await pending).toMatchObject({ isError: false })
  expect(second.calls).toEqual(['ping'])
  expect(states).toEqual(expected)
})

it.each([
  ['twice', true, 2],
  ['once when reconnection is disabled', false, 1],
])('tries a server that stays away %s and says that the call did not run', async (_times, enabled, attempts) => {
  const fixture = await startHttpMcpFixture()
  const { ping, states } = await connected(fixture.url, { ...RECONNECT, enabled })
  await fixture.close()
  await delay(50)
  const fetch = vi.spyOn(globalThis, 'fetch')
  onTestFinished(() => { fetch.mockRestore() })
  expect(await ping('gone')).toMatchObject({ isError: true, error: { info: { code: 'MCP_SERVER_UNAVAILABLE' } } })
  expect(fetch).toHaveBeenCalledTimes(attempts)
  // The connection keeps its tools and its reconnect budget, so a server that returns later is used at once.
  expect(states).toEqual([])
})
