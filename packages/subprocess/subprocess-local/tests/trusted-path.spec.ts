import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { trustedPath } from '../src/trusted-path.ts'

const entries = (...paths: string[]): string => paths.join(delimiter)
let root: string
let home: string
let repo: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-trusted-path-')))
  home = join(root, 'home')
  repo = join(home, 'repo')
  for (const directory of [join(home, 'bin'), join(repo, '.git'), join(repo, 'bin'), join(repo, 'sub'), join(root, 'tools')]) {
    await mkdir(directory, { recursive: true })
  }
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe('trustedPath', () => {
  it('drops relative entries and those inside a directory, and keeps the order of the others', async () => {
    const path = entries('', '.', 'bin', join(root, 'tools'), repo, join(repo, 'bin'), join(repo, 'later'), `${repo}-tools`, join(home, 'bin'))
    expect(await trustedPath(path, [repo], home)).toBe(entries(join(root, 'tools'), `${repo}-tools`, join(home, 'bin')))
  })

  it('drops entries anywhere in the repositories that enclose the directory', async () => {
    const nested = join(repo, '.agents', 'worktrees', 'topic')
    await mkdir(join(nested, '.git'), { recursive: true })
    const path = entries(join(repo, 'bin'), join(nested, 'bin'), join(home, 'bin'))
    expect(await trustedPath(path, [join(repo, 'sub')], home)).toBe(entries(join(home, 'bin')))
    expect(await trustedPath(path, [nested], home)).toBe(entries(join(home, 'bin')))
  })

  it.skipIf(process.platform === 'win32')('compares paths through symlinks, for entries that do not exist yet too', async () => {
    await symlink(repo, join(root, 'link'))
    await symlink(join(repo, 'bin'), join(root, 'linked-bin'))
    await symlink(join(root, 'tools'), join(repo, 'linked-tools'))
    const path = entries(join(root, 'linked-bin'), join(root, 'link', 'later'), join(repo, 'bin'), join(repo, 'linked-tools'), join(root, 'tools'))
    expect(await trustedPath(path, [repo], home)).toBe(join(root, 'tools'))
    expect(await trustedPath(path, [join(root, 'link')], home)).toBe(join(root, 'tools'))
  })

  it('keeps what the user installed when the directory or its repository contains the home directory', async () => {
    await mkdir(join(home, '.git'))
    const path = entries('.', join(home, 'bin'), join(repo, 'bin'))
    expect(await trustedPath(path, [home], home)).toBe(entries(join(home, 'bin'), join(repo, 'bin')))
    expect(await trustedPath(path, [repo], home)).toBe(join(home, 'bin'))
  })

  it('never returns an empty PATH, which would name the current directory', async () => {
    expect(await trustedPath('', [repo], home)).toBe(devNull)
    expect(await trustedPath(entries('.', join(repo, 'bin')), [repo], home)).toBe(devNull)
  })
})

it('trustedPathEnv distrusts the directory the host started in and the given ones', async () => {
  const other = join(root, 'other')
  vi.spyOn(process, 'cwd').mockReturnValue(repo)
  vi.stubEnv('PATH', entries(join(repo, 'bin'), join(other, 'bin'), join(root, 'tools')))
  const ctx = new Context()
  const fiber = await ctx.plugin(LocalSubprocessRuntime)
  try {
    expect(await ctx.subprocess.trustedPathEnv([])).toEqual({ PATH: entries(join(other, 'bin'), join(root, 'tools')) })
    expect(await ctx.subprocess.trustedPathEnv([other])).toEqual({ PATH: join(root, 'tools') })
    vi.stubEnv('PATH', undefined)
    expect(await ctx.subprocess.trustedPathEnv([other])).toEqual({ PATH: devNull })
  } finally { await fiber.dispose() }
})
