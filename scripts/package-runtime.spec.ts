import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { pruneNativeModules, replaceLinks } from './package-runtime.ts'

let modules: string

beforeEach(() => {
  modules = mkdtempSync(join(tmpdir(), 'dsh-linux-runtime-test-'))
  for (const file of [
    'node-pty/lib/index.js',
    'node-pty/third_party/conpty.dll',
    ...['conpty.node', 'conpty.pdb', 'conpty/conpty.dll', 'conpty/OpenConsole.exe'].map(name => `node-pty/prebuilds/win32-x64/${name}`),
    'node-pty/prebuilds/darwin-arm64/spawn-helper',
    ...['sharp-darwin-arm64', 'sharp-libvips-darwin-arm64', 'sharp-win32-x64'].map(name => `@img/${name}/package.json`),
    '@koromix/koffi-darwin-arm64/darwin_arm64/koffi.node',
    '@koromix/koffi-win32-x64/win32_x64/koffi.node',
    '@deepseek-ai/node-addon-system-darwin-arm64/bin/system.node',
    '@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/current.json',
    ...['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-x64'].map(name => `node-pty/prebuilds/${name}/pty.node`),
    ...['colour', 'sharp-linux-x64', 'sharp-libvips-linux-x64', 'sharp-linuxmusl-x64', 'sharp-libvips-linuxmusl-x64'].map(name => `@img/${name}/package.json`),
    ...['linux_x64', 'musl_x64'].map(name => `@koromix/koffi-linux-x64/${name}/koffi.node`),
    ...['glibc/system.node', 'musl/system.node', 'landlock-run'].map(name => `@deepseek-ai/node-addon-system-linux-x64/bin/${name}`),
  ]) {
    mkdirSync(dirname(join(modules, file)), { recursive: true })
    writeFileSync(join(modules, file), '')
  }
})

afterEach(() => { rmSync(modules, { recursive: true, force: true }) })

it('keeps only the files the target loads', () => {
  pruneNativeModules(modules, 'linux-x64')
  expect(readdirSync(join(modules, 'node-pty/prebuilds'))).toEqual(['linux-x64'])
  expect(readdirSync(join(modules, '@img')).filter(name => name.includes('linuxmusl'))).toEqual([])
  expect(readdirSync(join(modules, '@koromix/koffi-linux-x64'))).toEqual(['linux_x64'])
  expect(readdirSync(join(modules, '@deepseek-ai/node-addon-system-linux-x64/bin')).sort()).toEqual(['glibc', 'landlock-run'])
  expect(existsSync(join(modules, 'node-pty/third_party'))).toBe(false)
  expect(existsSync(join(modules, 'node-pty/lib/index.js'))).toBe(true)
})

it('keeps the macOS helper that starts terminals', () => {
  pruneNativeModules(modules, 'darwin-arm64')
  expect(readdirSync(join(modules, 'node-pty/prebuilds'))).toEqual(['darwin-arm64'])
  rmSync(join(modules, 'node-pty/prebuilds/darwin-arm64/spawn-helper'))
  expect(() => { pruneNativeModules(modules, 'darwin-arm64') }).toThrow('spawn-helper')
})

it('rejects macOS modules without the Computer Use helper', () => {
  rmSync(join(modules, '@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/current.json'))
  expect(() => { pruneNativeModules(modules, 'darwin-arm64') }).toThrow('dsh-cua-macos')
})

it('keeps the Windows console host without its debug symbols', () => {
  pruneNativeModules(modules, 'win32-x64')
  expect(readdirSync(join(modules, 'node-pty/prebuilds/win32-x64')).sort()).toEqual(['conpty', 'conpty.node', 'pty.node'])
  rmSync(join(modules, 'node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe'))
  expect(() => { pruneNativeModules(modules, 'win32-x64') }).toThrow('OpenConsole.exe')
})

it('rejects modules without the sandbox launcher', () => {
  rmSync(join(modules, '@deepseek-ai/node-addon-system-linux-x64/bin/landlock-run'))
  expect(() => { pruneNativeModules(modules, 'linux-x64') }).toThrow('landlock-run')
})

it('replaces links with files that load the same modules', () => {
  const sharp = join(modules, '@img/sharp-win32-x64')
  writeFileSync(join(sharp, 'package.json'), '{}')
  writeFileSync(join(sharp, 'index.cjs'), 'module.exports = 7')
  writeFileSync(join(sharp, 'versions.json'), '{ "vips": "8" }')
  symlinkSync('index.cjs', join(sharp, 'sharp.node'))
  symlinkSync('versions.json', join(sharp, 'versions.js'))
  replaceLinks(modules)
  const files = readdirSync(modules, { recursive: true, encoding: 'utf8' })
  expect(files.filter(name => lstatSync(join(modules, name)).isSymbolicLink())).toEqual([])
  const load = createRequire(join(modules, 'index.js'))
  // By path, because a compiled executable does not read the `exports` of a package either.
  expect(load(join(sharp, 'sharp.node'))).toBe(7)
  expect(load(join(sharp, 'versions'))).toEqual({ vips: '8' })
})

it('rejects a link that a file cannot replace', () => {
  symlinkSync('lib', join(modules, 'node-pty/linked'))
  expect(() => { replaceLinks(modules) }).toThrow('linked')
})
