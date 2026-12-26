/** Which package manifests an upstream release port sets to the new version. */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { alignPackageVersions } from './sync-deepseek-release.ts'

it('sets the DSH packages that the merge left at the old version', () => {
  const root = mkdtempSync(join(tmpdir(), 'sync-deepseek-release-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const write = (file: string, name: string, version: string): void => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), `${JSON.stringify({ name, version, private: true }, null, 2)}\n`)
  }
  const read = (file: string): string => readFileSync(join(root, file), 'utf8')
  write('packages/util/merged/package.json', '@deepseek-ai/dsh-merged', '2.0.0-rc.1')
  write('packages/util/fork-only/package.json', '@deepseek-ai/dsh-fork-only', '1.0.0')
  write('apps/cli/package.json', '@deepseek-ai/dsh', '1.0.0')
  // Not a DSH package, and a DSH package that upstream versions separately.
  write('packages/util/other/package.json', '@deepseek-ai/dshother', '1.0.0')
  write('benchmarks/package.json', '@deepseek-ai/dsh-benchmarks', '1.0.0')

  expect(alignPackageVersions('2.0.0-rc.1', root)).toEqual(['apps/cli/package.json', 'packages/util/fork-only/package.json'])

  expect(read('packages/util/fork-only/package.json'))
    .toBe('{\n  "name": "@deepseek-ai/dsh-fork-only",\n  "version": "2.0.0-rc.1",\n  "private": true\n}\n')
  expect(read('packages/util/other/package.json')).toContain('"version": "1.0.0"')
  expect(read('benchmarks/package.json')).toContain('"version": "1.0.0"')
  expect(alignPackageVersions('2.0.0-rc.1', root)).toEqual([])
})
