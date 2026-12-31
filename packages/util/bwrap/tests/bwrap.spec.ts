/**
 * Bubblewrap profile, runner argv, and diagnostic constants. The cases check
 * argument arrays only; `packages/sandbox/sandbox-local/tests/bwrap.e2e.ts`
 * runs the profile under a real `bwrap`.
 */

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { SandboxInvalidRootError } from '@deepseek-ai/dsh-sandbox'
import type { SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import {
  BWRAP_DENIAL_SIGNATURES,
  BWRAP_RUNNER_FAILURE_RULES,
  bwrapProfileArgs,
  bwrapProgram,
  bwrapRunnerArgv,
} from '@deepseek-ai/dsh-util-bwrap'
import { temporaryRuntimeMount } from '../src/runtime.ts'

const RO: SandboxPolicy = { mode: 'read-only', workspaceRoot: '/ws' }
const WW: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: '/ws' }

/** The read-only base every profile starts with. */
const BASE = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']

const tempDirs: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Create a temp directory removed after the test, returned as spelled by `mkdtemp`. */
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('bwrapProfileArgs', () => {
  it('read-only: whole tree read-only with fresh /dev and private PID-scoped /proc, no writable mounts', () => {
    expect(bwrapProfileArgs(RO)).toEqual(BASE)
  })

  it('read-only ignores explicit extra roots without inspecting them', () => {
    expect(bwrapProfileArgs({ ...RO, additionalWritableRoots: ['/absent-extra'] })).toEqual(BASE)
  })

  it('workspace-write adds an ephemeral /tmp and rebinds a missing workspace root as spelled', () => {
    expect(bwrapProfileArgs(WW)).toEqual([...BASE, '--tmpfs', '/tmp', '--bind', '/ws', '/ws'])
  })

  it('keeps the directory of a standalone executable under /tmp readable', () => {
    const { execPath } = process
    onTestFinished(() => {
      process.execPath = execPath
      vi.unstubAllGlobals()
    })
    vi.stubGlobal('Bun', { isStandaloneExecutable: true })
    process.execPath = '/tmp/.mount_dsh/usr/bin/dsh-bun'
    expect(bwrapProfileArgs(WW)).toEqual([
      ...BASE, '--tmpfs', '/tmp', '--ro-bind', '/tmp/.mount_dsh/usr/bin', '/tmp/.mount_dsh/usr/bin', '--bind', '/ws', '/ws',
    ])
    // An executable directly in /tmp must not expose the temporary files of other programs.
    process.execPath = '/tmp/dsh-bun'
    expect(bwrapProfileArgs(WW)).toEqual([...BASE, '--tmpfs', '/tmp', '--bind', '/ws', '/ws'])
  })

  it('workspace-write binds the canonical workspace and each explicit extra root after the /tmp mount', () => {
    const ws = realpathSync.native(tempDir('dsh-bwrap-ws-'))
    const extra = realpathSync.native(tempDir('dsh-bwrap-extra-'))
    expect(bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: ws, additionalWritableRoots: [extra] })).toEqual([
      ...BASE, '--tmpfs', '/tmp', '--bind', ws, ws, '--bind', extra, extra,
    ])
  })

  it('workspace-write binds a workspace under the temp directory once, even when it is also an extra root', () => {
    const ws = realpathSync.native(tempDir('dsh-bwrap-temp-ws-'))
    expect(bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: ws, additionalWritableRoots: [ws] })).toEqual([
      ...BASE, '--tmpfs', '/tmp', '--bind', ws, ws,
    ])
  })

  it('workspace-write rejects an extra root that is not a directory', () => {
    const file = join(tempDir('dsh-bwrap-file-'), 'file.txt')
    writeFileSync(file, 'file')
    expect(() => bwrapProfileArgs({ ...WW, additionalWritableRoots: [file] })).toThrow(SandboxInvalidRootError)
  })

  it('adds --unshare-net only when network is none', () => {
    expect(bwrapProfileArgs({ ...RO, network: 'none' })).toEqual([...BASE, '--unshare-net'])
    expect(bwrapProfileArgs({ ...RO, network: 'inherit' })).toEqual(BASE)
  })

  it('hides existing denied directories and files after writable binds and skips missing paths', () => {
    const ws = realpathSync.native(tempDir('dsh-bwrap-ws-'))
    const secretDir = realpathSync.native(tempDir('dsh-bwrap-secret-'))
    const secretFile = join(ws, 'secret.env')
    writeFileSync(secretFile, 'KEY=1')
    expect(bwrapProfileArgs({
      mode: 'workspace-write',
      workspaceRoot: ws,
      denyReadPaths: [secretDir, secretFile, '/does/not/exist/missing-secret'],
    })).toEqual([
      ...BASE,
      '--tmpfs', '/tmp',
      '--bind', ws, ws,
      '--tmpfs', secretDir, '--remount-ro', secretDir,
      '--ro-bind', '/dev/null', secretFile,
    ])
  })

  it('rejects relative denyReadPaths entries', () => {
    expect(() => bwrapProfileArgs({ ...RO, denyReadPaths: ['relative/secret'] })).toThrow(SandboxInvalidRootError)
  })
})

describe('temporaryRuntimeMount', () => {
  it.each([
    ['/tmp/.mount_dsh123', '/tmp/.mount_dsh123/deepseek-harness', '/tmp/.mount_dsh123/resources/app.asar/dsh/index.js'],
    ['/tmp/appimage_extracted_123', '/tmp/appimage_extracted_123/deepseek-harness', '/tmp/appimage_extracted_123/resources/app.asar/dsh/index.js'],
    ['/tmp/.mount_dsh123/resources', '/tmp/.mount_dsh123/resources/primary-runtime/dependencies/node/bin/node', '/tmp/.mount_dsh123/resources/app.asar/dsh/index.js'],
    ['/tmp/myapp', '/tmp/myapp/bin/node', '/tmp/myapp/share/app/app.js'],
  ])('restores the shared application directory %s read-only', (root, executable, moduleFile) => {
    expect(temporaryRuntimeMount(executable, moduleFile)).toEqual(['--ro-bind', root, root])
  })

  it.each([
    ['/tmp/node', '/tmp/resources/app.asar/index.js'],
    ['/opt/app/node', '/opt/app/resources/app.asar/index.js'],
    ['/tmp/node', '/tmp/project/node_modules/index.js'],
    ['/tmp/app/bin/node', '/tmp/app-other/resources/app.asar/index.js'],
  ])('leaves the private temp directory unchanged for %s with module %s', (executable, moduleFile) => {
    expect(temporaryRuntimeMount(executable, moduleFile)).toEqual([])
  })
})

describe('bwrapRunnerArgv', () => {
  it.each([RO, WW])('prefixes the $mode profile with the program', (policy) => {
    expect(bwrapRunnerArgv('/usr/bin/bwrap', policy)).toEqual(['/usr/bin/bwrap', ...bwrapProfileArgs(policy)])
  })
})

describe('diagnostic constants', () => {
  it('names the EROFS text of a write denied by the read-only binds', () => {
    expect(BWRAP_DENIAL_SIGNATURES).toEqual(['read-only file system'])
  })

  it('identifies a bwrap failure by its fatal prefix on any nonzero exit', () => {
    expect(BWRAP_RUNNER_FAILURE_RULES).toEqual([{ fatalSignatures: ['bwrap: '] }])
  })
})

describe.skipIf(process.platform === 'win32')('bwrapProgram', () => {
  function installed(): { root: string; home: string; personal: string; system: string } {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-bwrap-program-')))
    tempDirs.push(root)
    const home = join(root, 'home')
    for (const directory of [join(home, 'bin'), join(root, 'tools')]) {
      mkdirSync(directory, { recursive: true })
      writeFileSync(join(directory, 'bwrap'), '', { mode: 0o755 })
    }
    return { root, home, personal: join(home, 'bin'), system: join(root, 'tools') }
  }

  it('never takes the runner from the home directory, directly or through a link', () => {
    const { root, home, personal, system } = installed()
    mkdirSync(join(root, 'links'))
    symlinkSync(join(personal, 'bwrap'), join(root, 'links', 'bwrap'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('PATH', [personal, join(root, 'links'), system].join(delimiter))
    expect(bwrapProgram([])).toBe(join(system, 'bwrap'))
    vi.stubEnv('PATH', [personal, join(root, 'links')].join(delimiter))
    expect(bwrapProgram([])).toBeUndefined()
  })

  it('still finds a runner when the home directory is the file system root', () => {
    const { system } = installed()
    vi.stubEnv('HOME', '/')
    vi.stubEnv('PATH', system)
    expect(bwrapProgram([])).toBe(join(system, 'bwrap'))
    expect(bwrapProgram([], ['/'])).toBe(join(system, 'bwrap'))
  })

  it.runIf(existsSync('/usr/bin/bwrap')).each(['/usr', '/usr/bin'])('still finds the system runner when the home directory is %s', (home) => {
    vi.stubEnv('HOME', home)
    vi.stubEnv('PATH', '/usr/bin')
    expect(bwrapProgram([])).toBe('/usr/bin/bwrap')
  })
})
