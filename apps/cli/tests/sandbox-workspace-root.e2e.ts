import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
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
 * Keyless macOS check that a Session's own tool calls cannot move its write boundary: a scripted model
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
    ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write' })
    await ctx.plugin(SandboxedFileSystem, {})
    await ctx.plugin(WorkingDirectory, {})
    await ctx.plugin(LocalSandboxProvider, {})
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(ShellEnv, {})
    await ctx.plugin(SandboxBashExecutor, { timeoutMs: 30_000 })
    await ctx.plugin(ToolBash, {})
    await ctx.plugin(ToolFs, {})
    await ctx.plugin(AgentLoop, {})
    ctx.llm.registerAdapter(['mock'], adapter)

    const agent = await ctx.agentLoop.create(brandString<SessionId>('workspace-root'), { provider: 'mock', model: 'mock' }, { cwd: workspace })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    const results = agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
      .map(event => event.data.message.content.filter(block => block.type === 'text').map(block => block.text).join(''))
    expect(results).toHaveLength(4)
    expect(results[0]).toContain('Operation not permitted')
    expect(lstatSync(workspace).isDirectory()).toBe(true)
    expect(existsSync(byShell)).toBe(false)
    expect(existsSync(byTool)).toBe(false)
  })
})
