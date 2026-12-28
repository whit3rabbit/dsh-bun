import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createLazyRequire, embeddedFile, installedModule } from '../src/index.ts'

interface FixtureGlobal {
  __dshLazyRequireLoads?: number
}

const fixtureGlobal = globalThis as FixtureGlobal

afterEach(() => {
  delete fixtureGlobal.__dshLazyRequireLoads
})

it('resolves from the caller and caches the successful module value', () => {
  const load = createLazyRequire<{ value: number }>('./fixtures/value.cjs', import.meta.url)
  expect(fixtureGlobal.__dshLazyRequireLoads).toBeUndefined()
  const first = load()
  expect(first).toEqual({ value: 42 })
  expect(load()).toBe(first)
  expect(fixtureGlobal.__dshLazyRequireLoads).toBe(1)
})

it('does not cache a failed load', () => {
  const load = createLazyRequire<unknown>('./fixtures/missing.cjs', import.meta.url)
  expect(load).toThrow(/missing\.cjs/u)
  expect(load).toThrow(/missing\.cjs/u)
})

it('locates package files beside the entry of a standalone executable only', () => {
  expect(embeddedFile('packages/a/skill.md')).toBeUndefined()
  try {
    vi.stubGlobal('Bun', { isStandaloneExecutable: false, main: '/checkout/apps/cli/src/bin.ts' })
    expect(embeddedFile('packages/a/skill.md')).toBeUndefined()
    vi.stubGlobal('Bun', { isStandaloneExecutable: true, main: '/$bunfs/root/dsh-bun' })
    expect(embeddedFile('packages/a/skill.md')?.pathname).toMatch(/\/\$bunfs\/root\/packages\/a\/skill\.md$/)
  } finally { vi.unstubAllGlobals() }
})

it('resolves an installed package beside the executable only in a standalone one', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-installed-module-')))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }); vi.unstubAllGlobals(); vi.restoreAllMocks() })
  const entry = join(root, 'node_modules', 'beside', 'index.js')
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(entry, '')
  vi.spyOn(process, 'execPath', 'get').mockReturnValue(join(root, 'dsh-bun'))
  expect(installedModule('beside')).toBeUndefined()
  vi.stubGlobal('Bun', { isStandaloneExecutable: true })
  expect(installedModule('beside')?.href).toBe(pathToFileURL(entry).href)
  expect(() => installedModule('absent-package')).toThrow(expect.objectContaining({ code: 'MODULE_NOT_FOUND' }))
})
