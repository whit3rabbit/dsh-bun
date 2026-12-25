/** Profile reconciliation on Bun, through a real Loader and Bun's own module cache. Run with `bun test`. */
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import Hmr from '../src/index.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

function file(path: string, source: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, source)
}

function manifest(root: string, name: string, entry: string): void {
  file(join(root, 'package.json'), JSON.stringify({
    name, version: '1.0.0', type: 'module', exports: `./${entry}`, dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  file(join(root, 'cordis.patch.yml'), `- insert:\n    - id: ${name}\n      name: ${name}\n`)
}

/** Write a plugin whose entry imports `imports` and records its start with the imported value. */
function plugin(root: string, name: string, imports: string, { label = name, entry = 'index.js' } = {}): void {
  manifest(root, name, entry)
  file(join(root, entry), `import { value } from '${imports}'
export function apply(ctx) {
  ctx.get('reloadTrace').push('start:${label}:' + value)
  ctx.effect(() => () => { ctx.get('reloadTrace').push('stop:${label}') })
}
`)
}

async function fixture(prepare: (modules: string, home: string) => void, bundles: string[]) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hmr-bun-reload-')))
  const dir = join(home, 'profiles', 'test')
  const modules = join(dir, 'node_modules')
  initProfile(dir, bundles)
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  prepare(modules, home)
  const profile: ProfileContext = {
    name: 'test', dir, patchPath: join(dir, 'cordis.patch.yml'), home, cwd: home,
    installAnchor: join(home, 'package.json'), startedBundles: bundles, overlayPaths: [], telemetryDisabledEnv: undefined,
  }
  const rows = [{ insert: [
    { id: 'timer', name: 'cordis:timer' }, { id: 'hmr', name: 'cordis:hmr', config: { root: [] } },
  ] }]
  writeFileSync(profile.patchPath, JSON.stringify(rows))
  const trace: string[] = []
  let ready: (() => void) | undefined
  const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), (host) => {
    host.provide('profileContext', profile)
    host.provide('reloadTrace', trace)
    host.provide('appReady', { onReady(listener) { ready = listener; return () => { ready = undefined } } })
    host.loader.builtins.timer = Timer
    host.loader.builtins.hmr = Hmr
  })
  cleanups.push(async () => { await ctx.fiber.dispose(); rmSync(home, { recursive: true, force: true }) })
  await ctx.loader.await()
  ready?.()
  const reconcile = () => ctx.hmr.runExclusive(() => ctx.hmr.reconcileProfile())
  const select = (selected: string[]) => {
    const path = join(dir, 'package.json')
    const current = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    writeFileSync(path, JSON.stringify({ ...current, dsh: { profile: { bundles: selected } } }))
  }
  /** Return and clear the recorded starts and stops. */
  const taken = () => trace.splice(0).toSorted()
  return { ctx, home, modules, trace, taken, reconcile, select, profile, rows }
}

const applied = { warnings: [], pending: [] }

/** Wait for HMR's own watch, whose write-stability window is 2 seconds. */
async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('the change was not noticed')
    await sleep(50)
  }
}

test('reports a new plugin and an unchanged profile as applied', async () => {
  const f = await fixture((modules) => {
    plugin(join(modules, 'one'), 'one', './leaf.js')
    file(join(modules, 'one', 'leaf.js'), 'export const value = 1\n')
  }, ['one'])
  expect(f.taken()).toEqual(['start:one:1'])
  expect(await f.reconcile()).toEqual(applied)
  expect(f.taken()).toEqual([])
  plugin(join(f.modules, 'two'), 'two', './leaf.js')
  file(join(f.modules, 'two', 'leaf.js'), 'export const value = 1\n')
  f.select(['one', 'two'])
  expect(await f.reconcile()).toEqual(applied)
  expect(f.taken()).toEqual(['start:two:1'])
})

test('replaces a plugin whose indirectly imported file changed and leaves the others running', async () => {
  const f = await fixture((modules) => {
    plugin(join(modules, 'one'), 'one', './middle.js')
    file(join(modules, 'one', 'middle.js'), "export { value } from './leaf'\n")
    file(join(modules, 'one', 'leaf.js'), 'export const value = 1\n')
    plugin(join(modules, 'two'), 'two', './leaf.js')
    file(join(modules, 'two', 'leaf.js'), 'export const value = 1\n')
  }, ['one', 'two'])
  f.taken()
  file(join(f.modules, 'one', 'leaf.js'), 'export const value = 22\n')
  expect(await f.reconcile()).toEqual(applied)
  expect(f.taken()).toEqual(['start:one:22', 'stop:one'])
})

test('replaces an importer whose dependency moved its file', async () => {
  const dependency = (modules: string, entry: string, value: number) => {
    rmSync(join(modules, 'shared-lib'), { recursive: true, force: true })
    file(join(modules, 'shared-lib', 'package.json'), JSON.stringify({ name: 'shared-lib', type: 'module', exports: `./${entry}` }))
    file(join(modules, 'shared-lib', entry), `export const value = ${String(value)}\n`)
  }
  const f = await fixture((modules) => {
    plugin(join(modules, 'one'), 'one', 'shared-lib')
    dependency(modules, 'old.js', 1)
  }, ['one'])
  f.taken()
  dependency(f.modules, 'new.js', 2)
  expect(await f.reconcile()).toEqual(applied)
  expect(f.taken()).toEqual(['start:one:2', 'stop:one'])
})

test('loads the new entry of an upgrade that keeps the previous entry file', async () => {
  const f = await fixture((modules) => {
    plugin(join(modules, 'one'), 'one', './leaf.js', { label: 'v1', entry: 'old.js' })
    file(join(modules, 'one', 'leaf.js'), 'export const value = 1\n')
  }, ['one'])
  f.taken()
  f.select([])
  expect(await f.reconcile()).toEqual(applied)
  expect(f.taken()).toEqual(['stop:v1'])
  rmSync(join(f.modules, 'one'), { recursive: true })
  plugin(join(f.modules, 'one'), 'one', './leaf.js', { label: 'legacy', entry: 'old.js' })
  plugin(join(f.modules, 'one'), 'one', './leaf.js', { label: 'v2', entry: 'new.js' })
  file(join(f.modules, 'one', 'leaf.js'), 'export const value = 2\n')
  f.select(['one'])
  expect(await f.reconcile()).toEqual(applied)
  expect(f.taken()).toEqual(['start:v2:2'])
})

test('replaces a CommonJS plugin whose required file changed', async () => {
  const f = await fixture((modules) => {
    manifest(join(modules, 'common'), 'common', 'index.cjs')
    file(join(modules, 'common', 'index.cjs'), `const { value } = require('./helper.cjs')
exports.apply = (ctx) => { ctx.get('reloadTrace').push('start:common:' + value) }
`)
    file(join(modules, 'common', 'helper.cjs'), 'exports.value = 1\n')
  }, ['common'])
  f.taken()
  file(join(f.modules, 'common', 'helper.cjs'), 'exports.value = 22\n')
  expect(await f.reconcile()).toEqual(applied)
  expect(f.taken()).toEqual(['start:common:22'])
})

test('replaces a linked plugin whose files changed outside the profile', async () => {
  const f = await fixture((modules, home) => {
    const target = join(home, 'work', 'one')
    plugin(target, 'one', './leaf.js')
    file(join(target, 'leaf.js'), 'export const value = 1\n')
    mkdirSync(modules, { recursive: true })
    symlinkSync(target, join(modules, 'one'), process.platform === 'win32' ? 'junction' : 'dir')
  }, ['one'])
  f.taken()
  file(join(f.home, 'work', 'one', 'leaf.js'), 'export const value = 22\n')
  expect(await f.reconcile()).toEqual(applied)
  expect(f.taken()).toEqual(['start:one:22', 'stop:one'])
})

test('starts a failed upgrade once its nested file is corrected', async () => {
  const f = await fixture((modules) => {
    plugin(join(modules, 'one'), 'one', './middle.js')
    file(join(modules, 'one', 'middle.js'), "export { value } from './leaf.js'\n")
    file(join(modules, 'one', 'leaf.js'), 'export const value = 1\n')
  }, ['one'])
  f.taken()
  file(join(f.modules, 'one', 'leaf.js'), "throw new Error('broken release')\nexport const value = 2\n")
  await expect(f.reconcile()).rejects.toThrow('broken release')
  expect(f.taken()).toEqual(['stop:one'])
  file(join(f.modules, 'one', 'leaf.js'), 'export const value = 3\n')
  expect(await f.reconcile()).toEqual(applied)
  expect(f.taken()).toEqual(['start:one:3'])
})

test('starts a plugin once its missing dependency is installed', async () => {
  const f = await fixture((modules) => {
    plugin(join(modules, 'one'), 'one', './leaf.js')
    file(join(modules, 'one', 'leaf.js'), 'export const value = 0\n')
  }, ['one'])
  plugin(join(f.modules, 'one'), 'one', 'late-lib')
  await expect(f.reconcile()).rejects.toThrow('late-lib')
  expect(f.taken()).toEqual(['start:one:0', 'stop:one'])
  file(join(f.modules, 'late-lib', 'package.json'), JSON.stringify({ name: 'late-lib', type: 'module', exports: './index.js' }))
  file(join(f.modules, 'late-lib', 'index.js'), 'export const value = 1\n')
  expect(await f.reconcile()).toEqual(applied)
  expect(f.taken()).toEqual(['start:one:1'])
})

test('notices a bundle selected and a row disabled outside the application', async () => {
  const f = await fixture((modules) => {
    for (const name of ['one', 'two']) {
      plugin(join(modules, name), name, './leaf.js')
      file(join(modules, name, 'leaf.js'), 'export const value = 1\n')
    }
  }, ['one'])
  f.taken()
  f.select(['one', 'two'])
  await until(() => f.trace.includes('start:two:1'))
  writeFileSync(f.profile.patchPath, JSON.stringify([...f.rows, { id: 'one', disabled: true }]))
  await until(() => f.trace.includes('stop:one'))
  expect(f.taken()).toEqual(['start:two:1', 'stop:one'])
}, 40_000)
