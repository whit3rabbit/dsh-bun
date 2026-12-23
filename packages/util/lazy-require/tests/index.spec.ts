import { afterEach, expect, it, vi } from 'vitest'
import { createLazyRequire, embeddedFile } from '../src/index.ts'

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
