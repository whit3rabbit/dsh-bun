/** Real Agent and tool services around the plugin, for tests that call its tools. */

import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import BrowserUseRegistry from '@deepseek-ai/dsh-browser-use'
import { LlmAdapter, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { vi } from 'vitest'
import { cleanups } from './installed-browser.ts'

class SilentModel extends LlmAdapter {
  async * stream(): AsyncIterable<StreamChunk> { throw new Error('the model is not used') }
}

/** What a tool call returned to the model, and its failure code. */
export interface ToolAnswer {
  text: string
  code: string | undefined
}

/** Two Agents that work in `workspace`, with `home` as the harness's own directory. */
export async function mountTools() {
  const [home, workspace] = await Promise.all(['home', 'work'].map(async name => await realpath(await mkdtemp(join(tmpdir(), `dsh-browser-${name}-`))))) as [string, string]
  vi.stubEnv('DSH_HOME', home)
  cleanups.push(async () => {
    vi.unstubAllEnvs()
    for (const path of [home, workspace]) await rm(path, { recursive: true, force: true })
  })
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.use(BrowserUseRegistry)
  ctx.llm.registerAdapter(['fixture'], new SilentModel())
  const harness = await mountAgentLoopTestHarness(ctx)
  const create = (id: string) => harness.create(brandString<SessionId>(id), { provider: 'fixture', model: 'm' }, { cwd: workspace })
  const first = await create('browser-first')
  const second = await create('browser-second')
  const call = async (agent: Agent, name: string, args: unknown, signal = new AbortController().signal): Promise<ToolAnswer> => {
    const result = await executeToolFixture(ctx, {
      agent, name: `browser_${name}`, arguments: args, callId: brandString<ToolCallId>(`call-${name}`), signal,
    })
    return {
      text: result.content.map(block => block.type === 'text' ? block.text : `<${block.type}>`).join(''),
      code: result.error?.info?.code,
    }
  }
  return { ctx, home, workspace, first, second, call }
}
