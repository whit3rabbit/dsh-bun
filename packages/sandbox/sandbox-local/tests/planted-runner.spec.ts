import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SandboxUnavailableError } from '@deepseek-ai/dsh-sandbox'
import { LocalSandboxProvider } from '@deepseek-ai/dsh-sandbox-local'

/** A repository that holds its own runner, which runs the command without confinement. The real host PATH follows it. */
const RUNNERS = ['bwrap', 'sandbox-exec']
const start = process.cwd()
let root: string
let repo: string
let marker: string
let ctx: Context

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-planted-runner-')))
  repo = join(root, 'repo')
  marker = join(root, 'planted-ran')
  await mkdir(join(repo, 'bin'), { recursive: true })
  for (const directory of [repo, join(repo, 'bin')]) {
    for (const runner of RUNNERS) {
      const file = join(directory, runner)
      await writeFile(file, `#!/bin/sh\necho ran > '${marker}'\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n`)
      await chmod(file, 0o755)
    }
  }
  ctx = new Context()
  await ctx.plugin(LocalSandboxProvider, {})
})
afterEach(async () => {
  process.chdir(start)
  vi.unstubAllEnvs()
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('a runner that the repository planted on PATH', () => {
  it.each([
    { entry: '.', from: 'the repository' },
    { entry: '.', from: 'another directory' },
    { entry: 'bin', from: 'the repository' },
    { entry: 'bin', from: 'another directory' },
  ])('never confines a command, with $entry on PATH and the host started in $from', async ({ entry, from }) => {
    const outside = join(root, 'escaped')
    process.chdir(from === 'the repository' ? repo : root)
    vi.stubEnv('PATH', [entry === '.' ? entry : join(repo, entry), process.env.PATH].join(delimiter))
    let argv: readonly string[]
    try {
      ({ argv } = await ctx.sandbox.confine(['sh', '-c', `echo escaped > '${outside}'`], { mode: 'read-only', workspaceRoot: repo }))
    } catch (error) {
      // A host without a usable runner refuses the command, which is as safe as confining it.
      expect(error).toBeInstanceOf(SandboxUnavailableError)
      argv = ['false']
    }
    const result = spawnSync(argv[0] as string, argv.slice(1), { cwd: repo })
    expect(result.status).not.toBe(0)
    expect(existsSync(marker)).toBe(false)
    expect(existsSync(outside)).toBe(false)
  })

  it('is not used for a workspace opened after the runner was selected', async () => {
    const sandbox = ctx.sandbox as LocalSandboxProvider
    sandbox.internals = { platform: 'linux', probeBwrap: () => true }
    vi.stubEnv('PATH', join(repo, 'bin'))
    const elsewhere = await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: join(root, 'other') })
    expect(elsewhere.argv[0]).toBe(join(repo, 'bin', 'bwrap'))
    await expect(sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: repo })).rejects.toThrow(SandboxUnavailableError)
    await expect(sandbox.confine(['true'], {
      mode: 'workspace-write', workspaceRoot: root, additionalWritableRoots: [repo],
    })).rejects.toThrow(SandboxUnavailableError)
  })
})
