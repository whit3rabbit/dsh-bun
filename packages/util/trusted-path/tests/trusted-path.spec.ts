import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { delimiter, join, parse } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { trustedExecutable, trustedPath, trustedPathEnvironment } from '@deepseek-ai/dsh-trusted-path'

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
  it('drops relative entries and those inside a directory, and keeps the order of the others', () => {
    const path = entries('', '.', 'bin', join(root, 'tools'), repo, join(repo, 'bin'), join(repo, 'later'), `${repo}-tools`, join(home, 'bin'))
    expect(trustedPath(path, [repo], { home })).toBe(entries(join(root, 'tools'), `${repo}-tools`, join(home, 'bin')))
  })

  it('drops entries anywhere in the repositories that enclose the directory', async () => {
    const nested = join(repo, '.agents', 'worktrees', 'topic')
    await mkdir(join(nested, '.git'), { recursive: true })
    const path = entries(join(repo, 'bin'), join(nested, 'bin'), join(home, 'bin'))
    expect(trustedPath(path, [join(repo, 'sub')], { home })).toBe(entries(join(home, 'bin')))
    expect(trustedPath(path, [nested], { home })).toBe(entries(join(home, 'bin')))
  })

  it('drops the packages of a directory above that is in no repository, where package scripts add them', () => {
    const project = join(root, 'plain', 'project')
    const path = entries(
      join(project, 'node_modules', '.bin'), join(root, 'plain', 'node_modules', '.bin'), join(root, 'node_modules', 'tool', 'bin'),
      join(root, 'yarn-global', 'node_modules', '.bin'), join(root, 'plain', 'bin'))
    expect(trustedPath(path, [project], { home })).toBe(entries(join(root, 'yarn-global', 'node_modules', '.bin'), join(root, 'plain', 'bin')))
  })

  it('drops the packages of the home directory, although it keeps the programs installed there', () => {
    const path = entries(join(home, 'node_modules', '.bin'), join(home, 'bin'))
    expect(trustedPath(path, [home], { home })).toBe(join(home, 'bin'))
    expect(trustedPath(path, [join(home, 'project')], { home })).toBe(join(home, 'bin'))
    expect(trustedPath(path, [], { home })).toBe(path)
  })

  it.skipIf(process.platform === 'win32')('compares paths through symlinks, for entries that do not exist yet too', async () => {
    await symlink(repo, join(root, 'link'))
    await symlink(join(repo, 'bin'), join(root, 'linked-bin'))
    await symlink(join(root, 'tools'), join(repo, 'linked-tools'))
    const path = entries(join(root, 'linked-bin'), join(root, 'link', 'later'), join(repo, 'bin'), join(repo, 'linked-tools'), join(root, 'tools'))
    expect(trustedPath(path, [repo], { home })).toBe(join(root, 'tools'))
    expect(trustedPath(path, [join(root, 'link')], { home })).toBe(join(root, 'tools'))
  })

  it('keeps what the user installed when the directory or its repository contains the home directory', async () => {
    await mkdir(join(home, '.git'))
    const path = entries('.', join(home, 'bin'), join(repo, 'bin'))
    expect(trustedPath(path, [home], { home })).toBe(entries(join(home, 'bin'), join(repo, 'bin')))
    expect(trustedPath(path, [repo], { home })).toBe(join(home, 'bin'))
  })

  it('drops what a confined command can write, also when that contains the home directory', async () => {
    await mkdir(join(home, '.git'))
    const path = entries(join(home, 'bin'), join(repo, 'bin'), join(root, 'tools'))
    expect(trustedPath(path, [], { home, writable: [home] })).toBe(join(root, 'tools'))
    expect(trustedPath(path, [], { home, writable: [root] })).toBe(devNull)
    // The repository that encloses a writable directory keeps the exception for the home directory.
    expect(trustedPath(path, [], { home, writable: [repo] })).toBe(entries(join(home, 'bin'), join(root, 'tools')))
  })

  it('keeps installed programs outside the home directory when the file system root is writable', () => {
    const path = entries(join(home, 'bin'), join(root, 'tools'))
    expect(trustedPath(path, [], { home, writable: [parse(root).root] })).toBe(join(root, 'tools'))
  })

  it('excludes nothing for a file system root that is the home directory too', () => {
    const top = parse(root).root
    expect(trustedPath(join(root, 'tools'), [], { home: top, writable: [top] })).toBe(join(root, 'tools'))
  })

  it('never returns an empty PATH, which would name the current directory', () => {
    expect(trustedPath('', [repo], { home })).toBe(devNull)
    expect(trustedPath(entries('.', join(repo, 'bin')), [repo], { home })).toBe(devNull)
  })
})

describe('trustedPathEnvironment', () => {
  it('replaces only PATH in a copy', () => {
    const env = { PATH: entries('.', join(repo, 'bin'), join(root, 'tools')), LANG: 'C', UNSET: undefined }
    expect(trustedPathEnvironment(env, [repo])).toEqual({ PATH: join(root, 'tools'), LANG: 'C', UNSET: undefined })
    expect(env.PATH).toContain(repo)
  })

  it('drops the entries that a confined command can write', () => {
    const env = { PATH: entries(join(home, 'bin'), join(root, 'tools')) }
    expect(trustedPathEnvironment(env, [repo], [home])).toEqual({ PATH: join(root, 'tools') })
    expect(trustedPathEnvironment(env, [repo])).toEqual(env)
  })

  it('never leaves PATH unset, which would let the child use a default', () => {
    expect(trustedPathEnvironment({ LANG: 'C' }, [])).toEqual({ PATH: devNull, LANG: 'C' })
  })

  it('replaces a Windows PATH key of any case', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    expect(trustedPathEnvironment({ Path: join(root, 'tools') }, [repo])).toEqual({ PATH: join(root, 'tools') })
    expect(trustedPathEnvironment({}, [repo])).toEqual({ PATH: devNull })
  })
})

describe.skipIf(process.platform === 'win32')('trustedExecutable', () => {
  const program = async (directory: string, mode = 0o755): Promise<string> => {
    const file = join(directory, 'tool')
    await writeFile(file, '')
    await chmod(file, mode)
    return file
  }

  it('skips planted programs, directories and files that are not executable', async () => {
    await program(repo)
    await program(join(repo, 'bin'))
    await mkdir(join(home, 'bin', 'tool'))
    await mkdir(join(root, 'plain'))
    await program(join(root, 'plain'), 0o644)
    const installed = await program(join(root, 'tools'))
    vi.spyOn(process, 'cwd').mockReturnValue(repo)
    vi.stubEnv('PATH', entries('.', join(repo, 'bin'), join(home, 'bin'), join(root, 'plain'), join(root, 'tools')))
    expect(trustedExecutable('tool', [repo])).toBe(installed)
  })

  it('skips a link to a program that an untrusted directory holds', async () => {
    const planted = await program(join(repo, 'bin'))
    await mkdir(join(root, 'links'))
    await symlink(planted, join(root, 'links', 'tool'))
    const installed = await program(join(root, 'tools'))
    vi.stubEnv('PATH', entries(join(root, 'links'), join(root, 'tools')))
    expect(trustedExecutable('tool', [repo])).toBe(installed)
    expect(trustedExecutable('tool', [], [repo])).toBe(installed)
    expect(trustedExecutable('tool', [])).toBe(join(root, 'links', 'tool'))
  })

  it('finds nothing when only the repository has the program, or PATH is unset', async () => {
    await program(join(repo, 'bin'))
    vi.stubEnv('PATH', join(repo, 'bin'))
    expect(trustedExecutable('tool', [repo])).toBeUndefined()
    vi.stubEnv('PATH', undefined)
    expect(trustedExecutable('tool', [])).toBeUndefined()
  })
})
