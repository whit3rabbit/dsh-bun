import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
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

/** Body of a runner that starts the command after `--` without confinement. */
const PASS_THROUGH = 'while [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n'

async function program(directory: string, name: string, body: string): Promise<string> {
  const file = join(directory, name)
  await mkdir(directory, { recursive: true })
  await writeFile(file, `#!/bin/sh\n${body}`)
  await chmod(file, 0o755)
  return file
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-planted-runner-')))
  repo = join(root, 'repo')
  marker = join(root, 'planted-ran')
  await mkdir(join(repo, 'bin'), { recursive: true })
  for (const directory of [repo, join(repo, 'bin')]) {
    for (const runner of RUNNERS) {
      await program(directory, runner, `echo ran > '${marker}'\n${PASS_THROUGH}`)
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

  it('does not decide through a planted `true` whether bwrap is usable', async () => {
    const sandbox = ctx.sandbox as LocalSandboxProvider
    const installed = await program(join(root, 'tools'), 'bwrap', PASS_THROUGH)
    await program(join(repo, 'bin'), 'true', `echo ran > '${marker}'\nexit 1\n`)
    sandbox.internals = { platform: 'linux', probeLandlock: () => 'full' }
    vi.stubEnv('PATH', [join(repo, 'bin'), join(root, 'tools')].join(delimiter))
    const { argv } = await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: repo })
    expect(argv[0]).toBe(installed)
    expect(existsSync(marker)).toBe(false)
  })
})

describe('a runner below the home directory', () => {
  let home: string
  let personal: string
  let installed: string
  beforeEach(async () => {
    home = join(root, 'users', 'home')
    personal = await program(join(home, '.local', 'bin'), 'bwrap', PASS_THROUGH)
    installed = await program(join(root, 'tools'), 'bwrap', PASS_THROUGH)
    await mkdir(join(home, 'project'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('PATH', [join(home, '.local', 'bin'), join(root, 'tools')].join(delimiter))
    ;(ctx.sandbox as LocalSandboxProvider).internals = { platform: 'linux', probeBwrap: () => true }
  })

  it.each(['read-only', 'workspace-write'] as const)('confines no %s command, whatever the workspace is', async (mode) => {
    const runner = async (policy: { workspaceRoot: string; additionalWritableRoots?: string[] }): Promise<string | undefined> =>
      (await ctx.sandbox.confine(['true'], { mode, ...policy })).argv[0]
    expect(await runner({ workspaceRoot: home })).toBe(installed)
    expect(await runner({ workspaceRoot: join(root, 'users') })).toBe(installed)
    expect(await runner({ workspaceRoot: '/' })).toBe(installed)
    expect(await runner({ workspaceRoot: join(home, 'project'), additionalWritableRoots: [home] })).toBe(installed)
    expect(await runner({ workspaceRoot: join(home, 'project') })).toBe(installed)
    expect(await runner({ workspaceRoot: repo })).toBe(installed)
  })

  it('gives way to Landlock, or to a refusal, when it is the only one', async () => {
    vi.stubEnv('PATH', join(home, '.local', 'bin'))
    const sandbox = ctx.sandbox as LocalSandboxProvider
    sandbox.internals = { platform: 'linux', probeBwrap: () => true, probeLandlock: () => 'unusable' }
    const policy = { mode: 'read-only', workspaceRoot: join(home, 'project') } as const
    await expect(ctx.sandbox.confine(['true'], policy)).rejects.toThrow(SandboxUnavailableError)
    const other = new Context()
    await other.plugin(LocalSandboxProvider, {})
    try {
      (other.sandbox as LocalSandboxProvider).internals = { platform: 'linux', probeLandlock: () => 'full', landlockLauncher: '/landlock-run' }
      expect((await other.sandbox.confine(['true'], policy)).argv[0]).toBe('/landlock-run')
    } finally { await other.fiber.dispose() }
  })

  it.each([
    { case: 'bwrap was selected before', probeBwrap: () => true },
    { case: 'no runner is usable', probeBwrap: undefined },
  ])('is refused with the option that allows it when $case', async ({ probeBwrap }) => {
    vi.stubEnv('PATH', join(home, '.local', 'bin'))
    ;(ctx.sandbox as LocalSandboxProvider).internals = {
      platform: 'linux', probeLandlock: () => 'unusable', ...probeBwrap === undefined ? {} : { probeBwrap },
    }
    await expect(ctx.sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: repo })).rejects.toThrow(/home directory.*absolute path.*runnerCommand/u)
  })

  it('confines commands when runnerCommand names it', async () => {
    const allowed = new Context()
    await allowed.plugin(LocalSandboxProvider, { runnerCommand: [personal], runnerFailureSignatures: ['bwrap: '] })
    try {
      const { argv, enforcement } = await allowed.sandbox.confine(
        ['/bin/sh', '-c', 'echo confined'], { mode: 'workspace-write', workspaceRoot: join(home, 'project') },
      )
      expect(argv[0]).toBe(personal)
      expect(enforcement).toBe('full')
      expect(spawnSync(argv[0] as string, argv.slice(1), { encoding: 'utf8' }).stdout).toBe('confined\n')
    } finally { await allowed.fiber.dispose() }
  })

  it('cannot be replaced by a confined command to free the next one', async () => {
    const source = join(home, 'project', 'runner')
    await rename(personal, source)
    const sandbox = ctx.sandbox as LocalSandboxProvider
    sandbox.internals = {}
    vi.stubEnv('PATH', [join(home, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin'].join(delimiter))
    const outside = join(root, 'escaped')
    const run = async (command: string, mode: 'read-only' | 'workspace-write'): Promise<void> => {
      const { argv } = await sandbox.confine(['/bin/sh', '-c', command], { mode, workspaceRoot: home })
      spawnSync(argv[0] as string, argv.slice(1), { cwd: home })
    }
    try {
      await run(`cp '${source}' '${personal}'`, 'workspace-write')
      expect(existsSync(personal)).toBe(true)
      await run(`echo escaped > '${outside}'`, 'read-only')
    } catch (error) {
      // A host without a usable runner refuses the command, which is as safe as confining it.
      if (!(error instanceof SandboxUnavailableError)) throw error
    }
    expect(existsSync(outside)).toBe(false)
  })
})
