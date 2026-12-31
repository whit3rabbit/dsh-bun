import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findBrowser, isExecutableFile } from '../src/executable.ts'
import { browserArguments, launchBrowser, PROFILE_PREFIX, sweepProfiles, type LaunchOptions } from '../src/launch.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'dsh-browser-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const options = (executable: string): LaunchOptions => ({
  executable, profileRoot: join(root, 'profiles'), proxyPort: 9, headless: true, disableChromiumSandbox: false, timeoutMs: 5_000, shutdownGraceMs: 500,
})

describe('findBrowser', () => {
  const search = (platform: NodeJS.Platform, installed: string[], env: Record<string, string> = {}) =>
    ({ platform, env, home: '/home/u', usable: async (path: string) => installed.includes(path) })

  it('uses only the configured path when one is set', async () => {
    await expect(findBrowser('/opt/c', search('linux', ['/opt/c', '/usr/bin/chromium']))).resolves.toBe('/opt/c')
    await expect(findBrowser('/opt/x', search('linux', ['/usr/bin/chromium']))).rejects.toMatchObject({ code: 'BROWSER_UNAVAILABLE' })
    await expect(findBrowser('chromium', search('linux', ['chromium']))).rejects.toMatchObject({ code: 'BROWSER_UNAVAILABLE' })
  })

  it('searches absolute PATH entries but never relative ones', async () => {
    await expect(findBrowser(undefined, search('linux', ['/nix/bin/chromium'], { PATH: '.:bin:/nix/bin' }))).resolves.toBe('/nix/bin/chromium')
    await expect(findBrowser(undefined, search('linux', ['chromium', 'bin/chromium'], { PATH: '.:bin:' }))).rejects.toMatchObject({ code: 'BROWSER_UNAVAILABLE' })
  })

  it('finds per-user macOS applications', async () => {
    const path = '/home/u/Applications/Chromium.app/Contents/MacOS/Chromium'
    await expect(findBrowser(undefined, search('darwin', [path]))).resolves.toBe(path)
  })

  it('resolves a configured macOS .app bundle path and discovers Flatpak/Brave on Linux', async () => {
    const exe = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    await expect(findBrowser('/Applications/Google Chrome.app', search('darwin', [exe]))).resolves.toBe(exe)
    await expect(findBrowser('/Applications/Google Chrome.app/', search('darwin', [exe]))).resolves.toBe(exe)
    const flatpak = '/var/lib/flatpak/exports/bin/com.google.Chrome'
    await expect(findBrowser(undefined, search('linux', [flatpak]))).resolves.toBe(flatpak)
    await expect(findBrowser(undefined, search('linux', ['/usr/bin/brave']))).resolves.toBe('/usr/bin/brave')
  })

  it.skipIf(process.platform === 'win32')('accepts only executable files', async () => {
    const file = join(root, 'b')
    await writeFile(file, '')
    await expect(isExecutableFile(file)).resolves.toBe(false)
    await chmod(file, 0o700)
    await expect(isExecutableFile(file)).resolves.toBe(true)
    await expect(isExecutableFile(root)).resolves.toBe(false)
    await expect(isExecutableFile(join(root, 'none'))).resolves.toBe(false)
  })
})

describe('browser process', () => {
  it('keeps the Chromium sandbox unless told otherwise', () => {
    expect(browserArguments(options('/c'), '/p')).not.toContain('--no-sandbox')
    expect(browserArguments({ ...options('/c'), disableChromiumSandbox: true }, '/p')).toContain('--no-sandbox')
  })

  it('sweeps only profiles whose owner is gone', async () => {
    for (const name of ['ephemeral-11-a', 'ephemeral-22-b', 'other']) await mkdir(join(root, name))
    await sweepProfiles(root, pid => pid === 11)
    expect((await readdir(root)).sort()).toEqual(['ephemeral-11-a', 'other'])
    await sweepProfiles(join(root, 'none'))
  })

  it('sweeps profiles of an earlier process with the same id', async () => {
    const mine = `${PROFILE_PREFIX}a`
    for (const name of [mine, `ephemeral-${process.pid}-b`, `ephemeral-${process.pid}-1-c`]) await mkdir(join(root, name))
    await sweepProfiles(root, () => true)
    expect(await readdir(root)).toEqual([mine])
  })

  it('leaves nothing behind when the browser cannot start', async () => {
    await expect(launchBrowser(options(join(root, 'missing')), new AbortController().signal)).rejects.toMatchObject({ code: 'BROWSER_UNAVAILABLE' })
    expect(await readdir(join(root, 'profiles'))).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('leaves nothing behind when the program exits at once and reports stderr', async () => {
    const program = join(root, 'exits')
    await writeFile(program, '#!/bin/sh\necho "No usable sandbox!" >&2\nexit 3\n', { mode: 0o700 })
    await expect(launchBrowser(options(program), new AbortController().signal)).rejects.toMatchObject({
      code: 'BROWSER_UNAVAILABLE',
      message: expect.stringMatching(/No usable sandbox.*disableChromiumSandbox/su) as string,
    })
    expect(await readdir(join(root, 'profiles'))).toEqual([])
  })
})
