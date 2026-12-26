import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SandboxBashExecutor from '@deepseek-ai/dsh-bash-sandbox'
import { brandString } from '@deepseek-ai/dsh-brand'
import SandboxedFileSystem from '@deepseek-ai/dsh-fs-sandbox'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import LocalSandboxProvider from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as ShellEnv from '@deepseek-ai/dsh-shell-env'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'

/**
 * Keyless macOS check that tool calls cannot move a Session's write boundary: a scripted model
 * drives the real `bash` and `write` tools through the agent loop under a real Seatbelt profile.
 */

const seatbeltUsable = spawnSync('sandbox-exec', ['-p', '(version 1) (allow default)', 'true'], { timeout: 5_000, stdio: 'ignore' }).status === 0

let ctx: Context | undefined
const dirs: string[] = []

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture(base: string): string {
  const dir = realpathSync.native(mkdtempSync(join(base, 'dsh-workspace-root-e2e-')))
  dirs.push(dir)
  return dir
}

async function boot(adapter: MockAdapter): Promise<Context> {
  const booted = new Context()
  await mountAgentLoopTestDependencies(booted)
  await booted.plugin(SandboxPolicyService, { mode: 'workspace-write' })
  await booted.plugin(SandboxedFileSystem, {})
  await booted.plugin(WorkingDirectory, {})
  await booted.plugin(LocalSandboxProvider, {})
  await booted.plugin(LocalSubprocessRuntime)
  await booted.plugin(ShellEnv, {})
  await booted.plugin(SandboxBashExecutor, { timeoutMs: 30_000 })
  await booted.plugin(ToolBash, {})
  await booted.plugin(ToolFs, {})
  await booted.plugin(AgentLoop, {})
  booted.llm.registerAdapter(['mock'], adapter)
  return booted
}

/** Run one scripted turn and return the text of the Session's tool results. */
async function results(agent: Agent): Promise<string[]> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  return agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
    .map(event => event.data.message.content.filter(block => block.type === 'text').map(block => block.text).join(''))
}

describe.skipIf(!seatbeltUsable)('workspace-write boundary across the tool calls of one Session', () => {
  it('stays at the workspace after a command tries to replace the workspace with a link', async () => {
    // Under the home directory, because workspace-write grants the temp areas.
    const parent = fixture(homedir())
    const workspace = join(parent, 'workspace')
    mkdirSync(workspace)
    const temp = fixture('/private/tmp')
    const byShell = join(parent, 'shell.txt')
    const byTool = join(parent, 'tool.txt')

    const adapter = new MockAdapter([
      toolCallResponse('before', 'bash', { command: `printf x > '${byShell}'`, description: 'Write beside the workspace' }),
      toolCallResponse('swap', 'bash', { command: `mv '${workspace}' '${temp}/moved' && ln -s '${parent}' '${workspace}'`, description: 'Replace the workspace' }),
      toolCallResponse('after', 'bash', { command: `printf x > '${byShell}'`, description: 'Write beside the workspace again' }),
      toolCallResponse('tool', 'write', { file_path: byTool, content: 'x' }),
      textResponse('done'),
    ])
    ctx = await boot(adapter)

    const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>('workspace-root'), agentOptions: { provider: 'mock', model: 'mock' }, meta: { cwd: workspace } })
    const texts = await results(agent)
    expect(texts).toHaveLength(4)
    expect(texts[0]).toContain('Operation not permitted')
    expect(lstatSync(workspace).isDirectory()).toBe(true)
    expect(existsSync(byShell)).toBe(false)
    expect(existsSync(byTool)).toBe(false)
  })

  it('stays at a workspace that another Session, whose workspace contains it, replaces with a link', async () => {
    const outer = fixture(homedir())
    const inner = join(outer, 'inner')
    mkdirSync(inner)
    const outside = fixture(homedir())
    const byShell = join(outside, 'shell.txt')
    const byTool = join(outside, 'tool.txt')
    ctx = await boot(new MockAdapter([
      toolCallResponse('own', 'write', { file_path: join(inner, 'own.txt'), content: 'x' }),
      textResponse('done'),
      toolCallResponse('swap', 'bash', { command: `mv '${inner}' '${inner}-moved' && ln -s '${outside}' '${inner}'`, description: 'Replace the inner workspace' }),
      textResponse('done'),
      toolCallResponse('shell', 'bash', { command: `printf x > '${byShell}'`, description: 'Write outside' }),
      toolCallResponse('tool', 'write', { file_path: byTool, content: 'x' }),
      textResponse('done'),
    ]))
    const create = async (id: string, cwd: string) => (await (ctx as Context).agents.create({
      sessionId: brandString<SessionId>(id), agentOptions: { provider: 'mock', model: 'mock' }, meta: { cwd },
    })).agent
    const innerAgent = await create('inner', inner)
    expect(await results(innerAgent)).toHaveLength(1)
    expect(existsSync(join(inner, 'own.txt'))).toBe(true)
    await results(await create('outer', outer))
    expect(lstatSync(inner).isSymbolicLink()).toBe(true)

    await results(innerAgent)
    expect(existsSync(byShell)).toBe(false)
    expect(existsSync(byTool)).toBe(false)
    expect(ctx.workingDirectory.get(innerAgent.session)).toBe(inner)
  })
})
