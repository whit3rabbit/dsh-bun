import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { linuxScopePrograms } from '../src/linux-scope.ts'

const entries = (...paths: string[]): string => paths.join(delimiter)
let root: string
let repo: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-trusted-path-')))
  repo = join(root, 'repo')
  await mkdir(join(repo, 'bin'), { recursive: true })
  await mkdir(join(root, 'tools'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('trustedPathEnv distrusts the directory the host started in and the given ones', async () => {
  const other = join(root, 'other')
  vi.spyOn(process, 'cwd').mockReturnValue(repo)
  vi.stubEnv('PATH', entries(join(repo, 'bin'), join(other, 'bin'), join(root, 'tools')))
  const ctx = new Context()
  const fiber = ctx.use(LocalSubprocessRuntime)
  await fiber
  try {
    expect(await ctx.subprocess.trustedPathEnv([])).toEqual({ PATH: entries(join(other, 'bin'), join(root, 'tools')) })
    expect(await ctx.subprocess.trustedPathEnv([other])).toEqual({ PATH: join(root, 'tools') })
    vi.stubEnv('PATH', undefined)
    expect(await ctx.subprocess.trustedPathEnv([other])).toEqual({ PATH: devNull })
  } finally { await fiber.dispose() }
})

it.skipIf(process.platform === 'win32')('trustedExecutable skips a trusted entry whose program is a link into the repository', async () => {
  const [linked, tools, planted] = [join(root, 'linked'), join(root, 'tools'), join(repo, 'bin', 'git')]
  await mkdir(linked)
  for (const file of [planted, join(tools, 'git')]) await writeFile(file, '', { mode: 0o755 })
  await symlink(planted, join(linked, 'git'))
  vi.stubEnv('PATH', entries(join(repo, 'bin'), linked, tools))
  vi.spyOn(process, 'cwd').mockReturnValue(join(root, 'start'))
  const ctx = new Context()
  const fiber = ctx.use(LocalSubprocessRuntime)
  await fiber
  try {
    // The entry stays, because it holds other programs too.
    expect(await ctx.subprocess.trustedPathEnv([repo])).toEqual({ PATH: entries(linked, tools) })
    expect(await ctx.subprocess.trustedExecutable('git', [repo])).toBe(join(tools, 'git'))
    expect(await ctx.subprocess.trustedExecutable('git', [])).toBe(planted)
    // An absolute path is the caller's own choice.
    expect(await ctx.subprocess.trustedExecutable(join(linked, 'git'), [repo])).toBe(join(linked, 'git'))
    vi.stubEnv('PATH', linked)
    await expect(ctx.subprocess.trustedExecutable('git', [repo])).rejects.toThrow(SubprocessExecutableNotFoundError)
    await expect(ctx.subprocess.trustedExecutable('bin/git', [repo])).rejects.toThrow('relative path')
  } finally { await fiber.dispose() }
})

it.skipIf(process.platform === 'win32')('finds the systemd programs outside the repository, and names a path that cannot exist otherwise', async () => {
  for (const directory of [repo, join(repo, 'bin'), join(root, 'tools')]) {
    await writeFile(join(directory, 'systemd-run'), '')
    await chmod(join(directory, 'systemd-run'), 0o755)
  }
  vi.stubEnv('PATH', entries('.', join(repo, 'bin'), join(root, 'tools')))
  expect(linuxScopePrograms([repo])).toEqual({
    systemdRun: join(root, 'tools', 'systemd-run'), systemctl: join(devNull, 'systemctl'),
  })
})

it.skipIf(process.platform === 'win32')('takes no systemd program from the home directory, where a confined command may have written it', async () => {
  const home = join(root, 'home')
  for (const directory of [join(home, 'bin'), join(root, 'tools')]) {
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'systemd-run'), '')
    await chmod(join(directory, 'systemd-run'), 0o755)
  }
  vi.stubEnv('HOME', home)
  vi.stubEnv('PATH', entries(join(home, 'bin'), join(root, 'tools')))
  for (const cwd of [home, join(home, 'project')]) {
    expect(linuxScopePrograms([cwd]).systemdRun).toBe(join(root, 'tools', 'systemd-run'))
  }
  // An account whose home directory holds the installed programs keeps them.
  vi.stubEnv('HOME', '/')
  expect(linuxScopePrograms([repo]).systemdRun).toBe(join(home, 'bin', 'systemd-run'))
})

it.runIf(process.platform === 'linux').each(['.', 'bin'])('starts no systemd-run that the repository planted, with %s on PATH', async (entry) => {
  const marker = join(root, 'ran')
  for (const directory of [repo, join(repo, 'bin')]) {
    await writeFile(join(directory, 'systemd-run'), `#!/bin/sh\necho ran > '${marker}'\nexit 1\n`)
    await chmod(join(directory, 'systemd-run'), 0o755)
  }
  vi.stubEnv('PATH', entries(entry === '.' ? entry : join(repo, entry), process.env.PATH ?? ''))
  const ctx = new Context()
  const fiber = ctx.use(LocalSubprocessRuntime)
  await fiber
  const start = process.cwd()
  process.chdir(entry === '.' ? repo : root)
  try {
    const { exitCode } = await ctx.subprocess.spawn({
      argv: ['/bin/sh', '-c', 'exit 3'], cwd: repo, stdio: { stdin: 'ignore', stdout: { maxBytes: 1000 }, stderr: { maxBytes: 1000 } }, graceMs: 1000,
    }).done
    expect(exitCode).toBe(3)
    await expect(realpath(marker)).rejects.toThrow('ENOENT')
  } finally {
    process.chdir(start)
    await fiber.dispose()
  }
})
