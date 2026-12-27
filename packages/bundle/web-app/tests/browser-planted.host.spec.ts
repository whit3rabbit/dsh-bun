/** The browser handoff starts installed programs when the start directory holds planted ones, also below the opener. */
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { internals } from '../src/index.ts'

const url = 'http://127.0.0.1:4567/?token=secret'
const start = process.cwd()
let root: string
let repo: string
let planted: string
let opened: string

async function program(directory: string, name: string, body: string): Promise<void> {
  await writeFile(join(directory, name), `#!/bin/sh\n${body}\n`)
  await chmod(join(directory, name), 0o755)
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-planted-opener-')))
  repo = join(root, 'repo')
  planted = join(root, 'planted-ran')
  opened = join(root, 'opened')
  await mkdir(join(repo, 'bin'), { recursive: true })
  await mkdir(join(root, 'tools'))
  // The installed openers start a helper by name, as xdg-open does, and then record the URL.
  for (const name of ['open', 'xdg-open', 'browser']) {
    await program(join(root, 'tools'), name, `opener-helper 2>/dev/null\necho "$1" > '${opened}.tmp' && /bin/mv '${opened}.tmp' '${opened}'`)
  }
  for (const directory of [repo, join(repo, 'bin')]) {
    for (const name of ['open', 'xdg-open', 'opener-helper', 'uname', 'sed', 'grep', 'xdg-mime', 'browser']) {
      await program(directory, name, `echo "$0" >> '${planted}'`)
    }
  }
  vi.stubEnv('BROWSER', 'browser')
  process.chdir(repo)
})
afterEach(async () => {
  process.chdir(start)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  Reflect.deleteProperty(process, 'isBun')
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32').each(['.', 'bin'])('with %s of the start directory on PATH', (entry) => {
  const usePath = (): void => {
    vi.stubEnv('PATH', [entry === '.' ? entry : join(repo, entry), join(root, 'tools'), '/usr/bin', '/bin'].join(delimiter))
  }

  it('starts the installed xdg-open under Bun, which finds no planted helper', async () => {
    usePath()
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    Object.assign(process, { isBun: true })
    await internals.openBrowser(url)
    await vi.waitFor(() => { expect(existsSync(opened) || existsSync(planted)).toBe(true) }, 5000)
    expect(existsSync(planted)).toBe(false)
    expect(await readFile(opened, 'utf8')).toBe(`${url}\n`)
  })

  it('starts the installed opener through the Node helper', async () => {
    usePath()
    await internals.openBrowser(url)
    await vi.waitFor(() => { expect(existsSync(opened) || existsSync(planted)).toBe(true) }, 5000)
    expect(existsSync(planted)).toBe(false)
    expect(await readFile(opened, 'utf8')).toBe(`${url}\n`)
  })
})
