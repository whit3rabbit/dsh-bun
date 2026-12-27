/** A repository the host was started in must not supply the git that checks or clones a plugin. */
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initProfile } from '@deepseek-ai/dsh-app-boot'
import { chooseGitTransport } from '../src/git-transport.ts'
import { checkGitConnection } from '../src/github-connection.ts'
import { parseInstallSpec } from '../src/install-spec.ts'
import { runProfilePnpm } from '../src/operations.ts'

const start = process.cwd()
let root: string
let ran: string
let profile: string

/** Write a program that records its directory's name and fails. */
async function program(directory: string, name: string): Promise<void> {
  const file = join(root, directory, name)
  await mkdir(join(root, directory), { recursive: true })
  await writeFile(file, `#!/bin/sh\necho ${directory} >> '${ran}'\nexit 1\n`)
  await chmod(file, 0o755)
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-planted-git-')))
  ran = join(root, 'ran')
  profile = join(root, 'profiles', 'test')
  await program('repo/bin', 'git')
  await program('tools', 'git')
  process.chdir(join(root, 'repo'))
  vi.stubEnv('PATH', ['.', join(root, 'repo', 'bin'), join(root, 'tools'), process.env.PATH].join(delimiter))
})
afterEach(async () => {
  process.chdir(start)
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('git planted in the repository the host started in', () => {
  const spec = parseInstallSpec('git+https://git.example/acme/plugin.git')
  const limits = { timeoutMs: 5000, outputBytes: 4096, signal: new AbortController().signal }

  it('does not run for the connection check', async () => {
    if (spec.kind !== 'git') throw new Error('the fixture names a Git repository')
    await mkdir(profile, { recursive: true })
    expect(await checkGitConnection(spec, profile, limits)).toMatchObject({ exitCode: 1 })
    expect(await readFile(ran, 'utf8')).toBe('tools\n')
  })

  it('does not run for the transport check', async () => {
    await mkdir(profile, { recursive: true })
    expect(await chooseGitTransport(spec, profile, limits)).toBe(spec.spec)
    expect(await readFile(ran, 'utf8')).toBe('tools\ntools\n')
  })

  it.each(['cli', 'service'] as const)('does not run for the package manager of a %s operation', async (execution) => {
    const installAnchor = join(root, 'package.json')
    await writeFile(installAnchor, '{}\n')
    initProfile(profile, [])
    const result = await runProfilePnpm(
      { profile: 'test', home: root, installAnchor, cwd: join(root, 'repo') }, ['add', 'plugin'],
      { command: process.execPath, args: ['-e', "process.exitCode = require('node:child_process').spawnSync('git').status"], execution, outputBytes: 4096, activateNewBundles: false },
    )
    expect(result.exitCode).toBe(1)
    // The second run repairs the profile after the first one failed.
    expect(await readFile(ran, 'utf8')).toBe('tools\ntools\n')
  })
})
