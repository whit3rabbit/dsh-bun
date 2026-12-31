/** How an upstream release port merges package manifests and sets their versions. */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { alignPackageVersions, guardUpstreamWorkflow, mergeManifestValue } from './sync-deepseek-release.ts'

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

it('keeps what this fork added and removed in a manifest that upstream changed too', () => {
  const base = {
    version: '1.0.0',
    files: ['cordis.patch.yml', 'presets/old.patch.yml', 'dropped.js'],
    exports: { '.': { default: './lib/index.js' } },
    dependencies: { shared: '1', retired: '1' },
  }
  const ours = {
    version: '1.0.0',
    files: ['cordis.patch.yml', 'cordis.early.patch.yml', 'presets/old.patch.yml', 'cordis.bun.patch.yml'],
    exports: { '.': { bun: './src/index.ts', default: './lib/index.js' } },
    dependencies: { shared: '1', retired: '1', 'fork-only': '1' },
  }
  const theirs = {
    version: '2.0.0',
    files: ['cordis.patch.yml', 'presets/new.patch.yml', 'dropped.js'],
    exports: { '.': { types: './lib/index.d.ts', default: './lib/index.js' } },
    dependencies: { shared: '2', added: '1' },
  }

  const merged = mergeManifestValue(base, ours, theirs)

  expect(merged).toEqual({
    version: '2.0.0',
    files: ['cordis.patch.yml', 'cordis.early.patch.yml', 'presets/new.patch.yml', 'cordis.bun.patch.yml'],
    exports: { '.': { bun: './src/index.ts', types: './lib/index.d.ts', default: './lib/index.js' } },
    dependencies: { shared: '2', added: '1', 'fork-only': '1' },
  })
  // The first matching export condition wins.
  expect(JSON.stringify(merged)).toContain('".":{"bun"')
})

it('restricts every job to upstream, also when a job repeats the condition of a step', () => {
  const root = mkdtempSync(join(tmpdir(), 'sync-deepseek-release-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const file = join(root, 'ci.yml')
  const guard = "github.repository == 'deepseek-ai/deepseek-harness'"
  writeFileSync(file, `on:
  pull_request:
jobs:
  build:
    if: &validate \${{ ${guard} && (always()) }}
    steps:
      - if: &full >-
          (github.event_name == 'pull_request')
          || (github.event_name == 'push')
        run: build
  report:
    if: *validate
    steps: []
  coverage:
    if: *full
    steps: []
  folded:
    if: >-
      a
      && b
    steps: []
  plain:
    steps: []
`)

  expect(guardUpstreamWorkflow(file)).toBe(true)

  const conditions = readFileSync(file, 'utf8').split('\n').filter(line => line.startsWith('    if:'))
  expect(conditions).toEqual([
    `    if: &validate \${{ ${guard} && (always()) }}`,
    '    if: *validate',
    `    if: \${{ ${guard} && ((github.event_name == 'pull_request') || (github.event_name == 'push')) }}`,
    `    if: \${{ ${guard} && (a && b) }}`,
    `    if: ${guard}`,
  ])
  expect(guardUpstreamWorkflow(file)).toBe(false)
})
