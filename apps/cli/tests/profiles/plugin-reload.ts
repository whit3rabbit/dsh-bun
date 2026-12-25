/**
 * Verify that the standalone executable applies plugin installations, replacements and removals while it runs, and
 * notices a plugin installed by another process. Packages come from local archives, so no registry is needed.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'

const executable = resolve('dist/dsh-bun' + (process.platform === 'win32' ? '.exe' : ''))
const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-plugin-reload-')))
const env = { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1' }

async function file(path: string, source: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, source)
}

/** Pack a bundle whose plugin reports its version; `entries` maps each entry file to the version it reports. */
async function pack(name: string, version: string, main: string, entries: Record<string, string>): Promise<string> {
  const dir = join(home, 'packages', `${name}-${version}`)
  await file(join(dir, 'package.json'), JSON.stringify({
    name: `@fixture/${name}`, version, type: 'module', exports: { '.': `./${main}` }, dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  await file(join(dir, 'cordis.patch.yml'), `- insert:\n    - id: ${name}\n      name: "@fixture/${name}"\n`)
  await file(join(dir, 'leaf.js'), `export const leaf = '${version}'\n`)
  for (const [entry, label] of Object.entries(entries)) {
    await file(join(dir, entry), `import { leaf } from './leaf.js'
export function apply(ctx) {
  console.log('reload-probe start ${name} ${label} ' + leaf)
  ctx.effect(() => () => console.log('reload-probe stop ${name} ${label}'))
}
`)
  }
  const archive = join(home, `${name}-${version}.tgz`)
  const packed = spawnSync(process.execPath, ['pm', 'pack', '--filename', archive, '--ignore-scripts'], { cwd: dir, encoding: 'utf8' })
  assert.equal(packed.status, 0, packed.stderr)
  return archive
}

const first = await pack('upgraded', '1.0.0', 'main.js', { 'main.js': '1.0.0' })
// The second release moves its entry and keeps the file at the previous path.
const second = await pack('upgraded', '2.0.0', 'next.js', { 'main.js': 'legacy', 'next.js': '2.0.0' })
const outside = await pack('outside', '1.0.0', 'main.js', { 'main.js': '1.0.0' })
await file(join(home, 'profiles', 'web', 'package.json'), JSON.stringify({
  name: 'dsh-profile-web', private: true, dependencies: {}, dsh: { profile: { bundles: PROFILE_TEMPLATES.web.bundles } },
}))
const driver = join(home, 'driver', 'index.mjs')
await file(driver, `
export const inject = ['pluginManager', 'appReady']
export function apply(ctx) {
  const step = async (label, operation) => {
    const { application, restartReason, error } = await operation
    console.log('reload-probe ' + label + ' ' + application + (application === 'applied' ? '' : ' ' + JSON.stringify({ restartReason, error })))
  }
  ctx.appReady.onReady(() => { setTimeout(async () => {
    const manager = ctx.pluginManager
    await step('install', manager.installBundle(${JSON.stringify(first)}))
    await step('disable', manager.setBundleEnabled('@fixture/upgraded', false))
    await step('enable', manager.setBundleEnabled('@fixture/upgraded', true))
    await step('remove', manager.removeBundle('@fixture/upgraded'))
    await step('replace', manager.installBundle(${JSON.stringify(second)}))
    console.log('reload-probe done')
  }, 0) })
}
`)
const overlay = join(home, 'driver.patch.yml')
await writeFile(overlay, `- insert:\n    - id: reload-driver\n      name: ${JSON.stringify(driver)}\n`)

const child = spawn(executable, ['--profile', 'web', '--patch', overlay, '--no-open', '--port', '0'], {
  cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'],
})
let output = ''
const collect = (data: Buffer): void => { output += data.toString() }
child.stdout.on('data', collect)
child.stderr.on('data', collect)
const probes = (): string[] => [...output.matchAll(/^reload-probe (.+?)\r?$/gmu)].map(match => String(match[1]))

/** Wait until the application prints a probe line. */
async function printed(line: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!probes().includes(line)) {
    assert(child.exitCode === null, `the application exited with ${String(child.exitCode)}`)
    assert(Date.now() < deadline, `"${line}" did not appear within ${String(timeoutMs)} ms`)
    await new Promise(done => setTimeout(done, 50))
  }
}

try {
  await printed('done', 90_000)
  assert.deepEqual(probes(), [
    'start upgraded 1.0.0 1.0.0', 'install applied',
    'stop upgraded 1.0.0', 'disable applied',
    'start upgraded 1.0.0 1.0.0', 'enable applied',
    'stop upgraded 1.0.0', 'remove applied',
    'start upgraded 2.0.0 2.0.0', 'replace applied', 'done',
  ])
  const added = spawnSync(executable, ['plugin', '--profile', 'web', 'add', outside], { cwd: home, env, encoding: 'utf8', timeout: 60_000 })
  assert.equal(added.status, 0, added.stderr)
  await printed('start outside 1.0.0 1.0.0', 30_000)
  console.log('The executable applies plugin installations, upgrades and removals without a restart.')
} catch (error) {
  console.error(output.replace(/token=[^\s]+/gu, 'token=[redacted]'))
  throw error
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    await exited
    clearTimeout(timer)
  }
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
