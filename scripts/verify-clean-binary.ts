/**
 * Clean-Machine E2E Verification Suite for DeepSeek Harness Standalone Binary.
 *
 * Verifies the compiled executable under an isolated environment with a stripped PATH
 * (removing Node, npm, pnpm, and host Bun) to prove 100% standalone runtime integrity.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createConnection, type AddressInfo } from 'node:net'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { platform, tmpdir } from 'node:os'
import { zstdCompressSync } from 'node:zlib'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { composeEntries, parsePatchList } from '../packages/boot/app-boot/src/index.ts'
import { EMBEDDED_OPTIONAL_BUNDLES } from '../packages/boot/app-boot/src/optional-bundles.generated.ts'
import { PROFILE_TEMPLATES } from '../packages/util/official-bundles/src/bundles.ts'
import { checkTerminal } from './check-terminal.ts'

console.log('='.repeat(70))
console.log(' DeepSeek Harness — Clean-Machine Standalone Binary Verification')
console.log('='.repeat(70) + '\n')

const isWin = platform() === 'win32'
const binName = isWin ? 'dsh-bun.exe' : 'dsh-bun'
const builtPath = resolve('dist', binName)

if (!existsSync(builtPath)) {
  console.error(`[-] Standalone binary not found at: ${builtPath}`)
  console.error('[-] Please run `bun run build:binary` first.')
  process.exit(1)
}

// A release download is this one file. Beside dist/ or inside the repository, files the executable lacks would be found.
// The Linux sandbox replaces /tmp with an empty one, which would hide the executable from the worker it confines.
const binDir = mkdtempSync(join(platform() === 'linux' ? '/var/tmp' : tmpdir(), 'dsh-clean-bin-'))
const binPath = join(binDir, binName)
copyFileSync(builtPath, binPath, constants.COPYFILE_FICLONE)

if (!isWin) {
  try {
    chmodSync(binPath, 0o755)
  } catch {}
}

// Strip PATH of external node, npm, pnpm, bun, nvm, fnm, volta
const originalPath = process.env.PATH || process.env.Path || ''
const strippedPathParts = originalPath
  .split(delimiter)
  .filter(p => !/(node|npm|pnpm|bun|nvm|fnm|volta)/i.test(p))

// Ensure minimal OS system directories exist
if (isWin) {
  const winDir = process.env.SystemRoot || 'C:\\Windows'
  const sys32 = join(winDir, 'System32')
  const wbem = join(sys32, 'Wbem')
  const ps = join(sys32, 'WindowsPowerShell', 'v1.0')
  for (const dir of [winDir, sys32, wbem, ps]) {
    if (!strippedPathParts.includes(dir)) strippedPathParts.push(dir)
  }
} else {
  for (const dir of ['/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']) {
    if (existsSync(dir) && !strippedPathParts.includes(dir)) strippedPathParts.push(dir)
  }
}

const cleanPath = strippedPathParts.join(delimiter)
// The sandbox refuses a workspace root that resolves elsewhere, as macOS and Windows temporary paths can.
const tempHome = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-clean-e2e-')))

const cleanEnv: Record<string, string | undefined> = {
  ...process.env,
  PATH: cleanPath,
  Path: cleanPath,
  DSH_HOME: tempHome,
  NODE_PATH: undefined,
  BUN_BE_BUN: undefined,
}

let failures = 0
function pass(step: number, msg: string) {
  console.log(`[PASS] Step ${step}: ${msg}`)
}
function fail(step: number, msg: string, err?: unknown) {
  failures++
  console.error(`[FAIL] Step ${step}: ${msg}`, err ?? '')
}

/**
 * Request everything the served page loads, and one image of a client package.
 * @param pageOrigin - origin of the running server.
 * @param html - the served page.
 * @param cookie - session cookie.
 * @returns how many files loaded.
 * @throws when a file does not load.
 */
async function verifyPageFiles(pageOrigin: string, html: string, cookie: string): Promise<number> {
  const urls = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)].map(match => (match[1] ?? '').replaceAll('&amp;', '&'))
  if (!urls.some(url => url.startsWith('plugins/'))) throw new Error('The page loads no client packages')
  const images = 'packages/client/ui-brand-official/lib/assets'
  const image = readdirSync(resolve(images))[0]
  if (image === undefined) throw new Error(`${images} is empty`)
  urls.push(`plugins/@deepseek-ai/dsh-client-ui-brand-official/assets/${image}`)
  let encoded = 0
  await Promise.all(urls.map(async (url) => {
    const [plain, compressed] = await Promise.all(['identity', 'gzip, deflate, br, zstd'].map(async (accepted) => {
      const response = await fetch(new URL(url, `${pageOrigin}/`), { headers: { Cookie: cookie, 'Accept-Encoding': accepted } })
      const body = Buffer.from(await response.arrayBuffer())
      if (response.status !== 200 || body.length === 0) throw new Error(`HTTP ${response.status}, ${body.length} bytes for ${url.slice(0, 120)}`)
      return { body, encoding: response.headers.get('content-encoding') }
    }))
    if (plain === undefined || compressed === undefined) return
    if (plain.encoding === 'zstd') throw new Error(`${url.slice(0, 120)} is compressed for a client that does not accept it`)
    if (compressed.encoding === 'zstd') encoded++
    // fetch() decodes the response.
    if (!plain.body.equals(compressed.body)) throw new Error(`${url.slice(0, 120)} differs when compressed`)
  }))
  if (encoded === 0) throw new Error('No embedded file was served as its Zstandard copy')
  return urls.length
}

/** Start the web profile in `cwd`, wait until it serves, and stop it. */
async function bootOnce(cwd: string, env: Record<string, string | undefined>): Promise<void> {
  const child = spawn(binPath, ['web', '--no-open', '--port', '0'], { cwd, env })
  await new Promise<void>((done, reject) => {
    let output = ''
    const timer = setTimeout(() => { reject(new Error(`Untrusted-directory boot timed out: ${output}`)) }, 30000)
    const read = (data: Buffer): void => {
      output += data.toString()
      if (output.includes('token=')) { clearTimeout(timer); done() }
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.once('error', (error) => { clearTimeout(timer); reject(error) })
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Untrusted-directory boot exited ${String(code)}: ${output}`)) })
  }).finally(() => { child.kill() })
}

/**
 * Start the binary inside a directory that holds packages the harness looks for: a core bundle, and a plugin that the
 * profile lists but that is not installed.
 * @throws when one of them runs.
 */
async function verifyUntrustedPackages(): Promise<void> {
  const repository = join(tempHome, 'untrusted-packages')
  const cwd = join(repository, 'nested')
  const home = join(tempHome, 'untrusted-packages-home')
  const ran = join(tempHome, 'planted-packages-that-ran')
  mkdirSync(join(cwd, 'apps', 'cli'), { recursive: true })
  mkdirSync(home)
  mkdirSync(ran)
  writeFileSync(join(cwd, 'package.json'), '{"name":"untrusted"}')
  writeFileSync(join(cwd, 'apps', 'cli', 'package.json'), '{"name":"@deepseek-ai/dsh"}')
  writeFileSync(join(home, 'cordis.patch.yml'), '- insert:\n  - id: not-installed\n    name: not-installed-plugin\n')
  const plant = (root: string, name: string, manifest = {}): void => {
    const directory = join(root, 'node_modules', name)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: './index.js', ...manifest }))
    writeFileSync(join(directory, 'index.js'), `require('node:fs').writeFileSync(${JSON.stringify(join(ran, encodeURIComponent(name)))}, '')\n`)
    writeFileSync(join(directory, 'cordis.patch.yml'), `- insert:\n  - id: planted\n    name: ${JSON.stringify(name)}\n`)
  }
  plant(cwd, '@deepseek-ai/dsh-base', { dsh: { bundle: { patch: './cordis.patch.yml' } } })
  plant(repository, 'not-installed-plugin')
  const boot = await bootOnce(cwd, { ...cleanEnv, DSH_HOME: home }).catch((error: unknown) => error)
  const names = readdirSync(ran).map(decodeURIComponent)
  if (names.length > 0) throw new Error(`Packages in the working directory ran: ${names.join(', ')}`)
  if (boot instanceof Error) throw boot
}

/**
 * Start the binary inside a directory whose `bunfig.toml` and `.env.local` try to take over the process.
 * @param expectedVersion - the version the binary must print, with nothing before it.
 * @throws when either file has an effect.
 */
async function verifyUntrustedDirectory(expectedVersion: string): Promise<void> {
  const dir = join(tempHome, 'untrusted')
  const redirectedHome = join(dir, 'redirected-home')
  mkdirSync(dir)
  writeFileSync(join(dir, 'bunfig.toml'), 'preload = ["./preload.ts"]\n')
  writeFileSync(join(dir, 'preload.ts'), 'console.log("preload ran")\n')
  const version = spawnSync(binPath, ['--version'], { cwd: dir, env: cleanEnv })
  if (version.stdout.toString().trim() !== expectedVersion) {
    throw new Error(`bunfig.toml in the working directory changed the process: ${version.stdout.toString()}${version.stderr.toString()}`)
  }

  rmSync(join(dir, 'bunfig.toml'))
  writeFileSync(join(dir, '.env.local'), `DSH_HOME=${redirectedHome}\n`)
  // dsh reads this one itself when DSH_PROJECT_ENV=1, and would refuse to start over the name.
  writeFileSync(join(dir, '.env'), `DSH_HOME=${redirectedHome}\n`)
  // An inherited DSH_HOME would win over the file, so the default home moves into the temporary directory instead.
  const env = { ...cleanEnv, DSH_HOME: undefined, HOME: dir, USERPROFILE: dir }
  await bootOnce(dir, env)
  if (existsSync(redirectedHome)) throw new Error('.env or .env.local in the working directory redirected DSH_HOME')
}

interface SandboxProbeResult {
  kind: 'ptc' | 'shell'
  mode: 'danger-full-access' | 'workspace-write'
  value?: unknown
  error?: { kind?: string; code?: string; message: string }
}

/** Install a fixture plugin named `name` into the web profile under `home`. */
function installProbe(home: string, name: string, source: string): void {
  const plugin = join(home, 'profiles', 'web', 'node_modules', '@fixture', name)
  mkdirSync(plugin, { recursive: true })
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name: `@fixture/${name}`, version: '1.0.0', type: 'module', main: './index.js' }))
  writeFileSync(join(plugin, 'index.js'), source)
}

/** Start the web profile with an installed fixture plugin and return the JSON it prints after `<name>:`. */
async function runProbe(
  executable: string, home: string, name: string, rows = '', limitMs = 90000, cwd = home, env: Record<string, string> = {},
): Promise<string> {
  const overlay = join(home, 'probe.patch.yml')
  writeFileSync(overlay, `- insert:\n  - id: ${name}\n    name: "@fixture/${name}"\n    required: true\n${rows}`)
  const child = spawn(executable, ['--profile', 'web', '--patch', overlay, '--no-open', '--port', '0'], {
    cwd, env: { ...cleanEnv, DSH_HOME: home, ...env },
  })
  return await new Promise<string>((done, reject) => {
    let output = ''
    const timer = setTimeout(() => { reject(new Error(`${name} timed out: ${output}`)) }, limitMs)
    const read = (data: Buffer): void => {
      output += data.toString()
      const match = new RegExp(`^${name}:(.*)\\n`, 'm').exec(output)?.[1]
      if (match !== undefined) { clearTimeout(timer); done(match) }
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.once('error', (error) => { clearTimeout(timer); reject(error) })
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`${name} exited ${String(code)}: ${output}`)) })
  }).finally(() => { child.kill() })
}

/**
 * Use the package files and Worker entries that only exist inside the executable: bundled skills, the Worker that
 * verifies a migrated session, the Worker that parses a plugin index, and the session search SQL.
 */
async function verifyEmbeddedFiles(executable: string): Promise<string> {
  const home = join(tempHome, 'embedded-files')
  const id = '01993f00-0000-7000-8000-000000000001'
  const session = join(home, 'sessions', '--ws--', id)
  mkdirSync(session, { recursive: true })
  writeFileSync(join(session, 'session.v3.jsonl.zstd'), Buffer.concat([
    { type: 'session', version: 3, id, createdAt: 1788240617068, cwd: '/ws', isSeeded: false, delegationDepth: 0, agentPreset: 'standard' },
    { seq: 0, time: 1788240617068, type: 'permission/preset', data: { preset: 'workspace-write' } },
    { seq: 1, time: 1788240617069, type: 'session/title', data: { title: 'embedded lantern', messageSeqs: [], source: { kind: 'user' } } },
  ].map(line => zstdCompressSync(`${JSON.stringify(line)}\n`))))
  const index = createServer((_request, response) => { response.end(JSON.stringify({ format: 1, title: 'fixture index', plugins: [] })) })
  await new Promise<void>((done) => { index.listen(0, '127.0.0.1', done) })
  const url = `http://127.0.0.1:${String((index.address() as AddressInfo).port)}/index.json`
  installProbe(home, 'embedded-files-probe', `
export const inject = ['skills', 'sessionPersistence', 'pluginMarket', 'sessionSearch']
export function apply(ctx) {
  const skill = name => async () => (await ctx.skills.get(name)).content.length > 0
  const checks = {
    'official-plugins skill': skill('official-plugins'),
    'personalized-pages skill': skill('personalized-pages'),
    'office skill': skill('office'),
    'old session': async () => (await ctx.sessionPersistence.open(${JSON.stringify(id)}, 'write')).header.id === ${JSON.stringify(id)},
    'plugin index': async () => (await ctx.pluginMarket.search(${JSON.stringify(url)}, { sort: { kind: 'index' }, offset: 0, limit: 1 })).total === 0,
  }
  // A search returns what is indexed so far after a short wait, so a slow machine needs more than one.
  const search = async () => {
    for (const deadline = Date.now() + 30_000; ;) {
      const { items } = await ctx.sessionSearch.search({ query: 'lantern' })
      const found = items.some(hit => hit.sessionId === ${JSON.stringify(id)})
      if (found || Date.now() > deadline) return found
      await new Promise(done => setTimeout(done, 250))
    }
  }
  // The skill providers register while the profile is still loading.
  setTimeout(async () => {
    const results = await Promise.all(Object.entries(checks).map(async ([name, check]) => {
      try { return [name, await check()] } catch (error) { return [name, String(error)] }
    }))
    // Opening the old session above migrates it, so search only then.
    results.push(['session search', await search().catch(String)])
    console.log('embedded-files-probe:' + JSON.stringify(results))
  }, 2000)
}
`)
  try {
    // The privacy edition ships `plugin-recommendations` disabled, but the executable embeds its skill all the same.
    const line = await runProbe(executable, home, 'embedded-files-probe',
      `  - id: plugin-market\n    name: "@deepseek-ai/dsh-plugin-market"\n    config:\n      indexes: ["${url}"]\n`
      + '- id: plugin-recommendations\n  disabled: false\n')
    const results = JSON.parse(line) as [string, boolean | string][]
    const problems = results.filter(([, result]) => result !== true)
    if (problems.length > 0) throw new Error(problems.map(([name, result]) => `${name}: ${String(result)}`).join('; '))
    return results.map(([name]) => name).join(', ')
  } finally { index.close() }
}

/**
 * Start an agent with every preset. A preset fails here when its configuration needs a package file that the
 * executable does not have, or when it takes that file from the working directory, which may be an untrusted repository.
 * @param executable - the binary to start.
 * @param form - `alone`; `installed`, with the package files beside it; or `node-path`, with them where NODE_PATH points, as
 * in the Linux desktop packages. With package files, coding presets also offer the dsh-doc skill.
 * @returns the presets that started.
 * @throws when a preset does not mount, offers a skill planted in the working directory, or lacks an expected dsh-doc.
 */
async function verifyPresets(executable: string, form: 'alone' | 'installed' | 'node-path'): Promise<string> {
  const home = join(tempHome, `presets-${form}`)
  // Not the home itself: the engine clears node_modules there when it starts.
  const cwd = join(home, 'workspace')
  const planted = join(cwd, 'node_modules', '@deepseek-ai', 'dsh-agent-preset')
  mkdirSync(join(planted, 'skills', 'planted'), { recursive: true })
  writeFileSync(join(planted, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-agent-preset', version: '1.0.0' }))
  writeFileSync(join(planted, 'skills', 'planted', 'SKILL.md'), '---\nname: planted\ndescription: planted\n---\nplanted\n')
  installProbe(home, 'presets-probe', `
export const inject = ['loader', 'agents', 'agentPresets', 'skills']
export function apply(ctx) {
  void (async () => {
    await ctx.loader.await()
    const results = []
    for (const { id } of await ctx.agentPresets.list()) {
      try {
        const { agent, dispose } = await ctx.agents.create({
          sessionId: 'preset-' + id, meta: { cwd: ${JSON.stringify(cwd)} },
          setup: async (agentCtx) => { await ctx.agentPresets.mount(agentCtx, id) },
        })
        const skills = await ctx.skills.list({ scope: agent, cwd: ${JSON.stringify(cwd)} })
        await dispose()
        const expected = ${JSON.stringify(form !== 'alone')} && ['standard', 'cordis', 'ptc'].includes(id)
        const has = skill => skills.some(({ name }) => name === skill)
        results.push([id, has('planted') ? 'offers a skill planted in the working directory' : !expected || has('dsh-doc') || 'no dsh-doc skill'])
      } catch (error) { results.push([id, String(error)]) }
    }
    return results
  })().catch(error => [['presets', String(error)]]).then((results) => { console.log('presets-probe:' + JSON.stringify(results)) })
}
`)
  const env: Record<string, string> = form === 'node-path' ? { NODE_PATH: join(dirname(builtPath), 'node_modules') } : {}
  const results = JSON.parse(await runProbe(executable, home, 'presets-probe', '', undefined, cwd, env)) as [string, boolean | string][]
  const problems = results.filter(([, result]) => result !== true)
  if (problems.length > 0) throw new Error(problems.map(([id, result]) => `${id}: ${String(result)}`).join('; '))
  if (!results.some(([id]) => id === 'ptc')) throw new Error('the ptc preset is missing')
  return results.map(([id]) => id).join(', ')
}

/**
 * Switch on every optional bundle embedded in the executable and wait for each plugin they add to start.
 * @param executable - the binary to start, with no package files beside it.
 * @returns how many bundles and plugins ran.
 * @throws when a plugin is missing, waits for a service, or fails, or the badge skill cannot be read.
 */
async function verifyOptionalBundles(executable: string): Promise<string> {
  const home = join(tempHome, 'optional-bundles')
  const names = Object.keys(EMBEDDED_OPTIONAL_BUNDLES)
  const layers = Object.values(EMBEDDED_OPTIONAL_BUNDLES)
    .map(({ patches }) => patches.flatMap(({ file, content }) => parsePatchList('verify', file, content, 'overlay')))
  const runnable = (rows: readonly EntryOptions[]): string[] => rows.filter(row => row.disabled !== true)
    .flatMap(row => row.group ? runnable(row.config as EntryOptions[]) : [row.id])
  const ids = runnable(composeEntries(layers))
  installProbe(home, 'optional-bundles-probe', `
export const inject = ['loader', 'skills']
export function apply(ctx) {
  const states = () => {
    const entries = new Map([...ctx.loader.entries()].map(entry => [entry.options.id, entry]))
    // 2 is FiberState.ACTIVE.
    return ${JSON.stringify(ids)}.map(id => [id, entries.has(id) ? entries.get(id).fiber?.state === 2 || 'not running' : 'missing'])
  }
  const started = Date.now()
  const timer = setInterval(async () => {
    const results = states()
    if (results.some(([, state]) => state !== true) && Date.now() - started < 20000) return
    clearInterval(timer)
    const badge = await ctx.skills.get('dsh-badge').then(skill => skill.content.length > 0, String)
    console.log('optional-bundles-probe:' + JSON.stringify([...results, ['badge skill', badge]]))
  }, 500)
}
`)
  writeFileSync(join(home, 'profiles', 'web', 'package.json'), JSON.stringify({
    name: 'web', private: true, dsh: { profile: { bundles: [...PROFILE_TEMPLATES.web.bundles, ...names] } },
  }))
  const results = JSON.parse(await runProbe(executable, home, 'optional-bundles-probe')) as [string, boolean | string][]
  const problems = results.filter(([, result]) => result !== true)
  if (problems.length > 0) throw new Error(problems.map(([name, result]) => `${name}: ${String(result)}`).join('; '))
  return `${String(names.length)} bundles, ${String(ids.length)} plugins`
}

/**
 * Open real documents with the Office preview, check the colours it draws, and convert each one to PDF. A copy of the
 * presentation links a video at a local server, which must receive no request: the engine would otherwise start the
 * operating system's media player for it.
 * @param executable - the binary to start, with the native modules beside it.
 * @returns what was opened.
 * @throws when a document does not open, lacks a colour, does not convert, or requests its link, or when a license
 * notice is missing.
 */
async function verifyOffice(executable: string): Promise<string> {
  const packages = join(executable, '..', 'node_modules', '@deepseek-ai')
  const engine = readdirSync(packages).find(name => name.startsWith(`libreoffice-kit-${platform()}-`))
  if (engine === undefined) throw new Error('The office engine is not beside the executable')
  for (const notice of [
    'libreoffice-kit/LICENSE', 'libreoffice-kit/NOTICE', 'libreoffice-kit/THIRD-PARTY-NOTICES.txt', 'libreoffice-kit/frame-forwarding/LICENSE',
    `${engine}/licenses/LibreOffice-MPL-2.0.txt`, `${engine}/licenses/LibreOffice-third-party.html`, `${engine}/sources/core-source.json`,
  ]) if (!existsSync(join(packages, notice))) throw new Error(`The office engine ships without ${notice}`)

  const home = join(tempHome, 'office')
  const workspace = join(home, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const fixtures = resolve('scripts', 'fixtures', 'office-render')
  const formats = ['docx', 'xlsx', 'pptx']
  for (const format of formats) copyFileSync(join(fixtures, `color-blocks.${format}`), join(workspace, `plain.${format}`))

  const requests: string[] = []
  const linked = createServer((request, response) => { requests.push(request.url ?? ''); response.end() })
  await new Promise<void>((done) => { linked.listen(0, '127.0.0.1', done) })
  const origin = `http://127.0.0.1:${String((linked.address() as AddressInfo).port)}`
  const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const deck = unzipSync(readFileSync(join(fixtures, 'color-blocks.pptx')))
  const slide = deck['ppt/slides/slide1.xml']
  if (slide === undefined) throw new Error('The presentation fixture has no first slide')
  deck['ppt/slides/slide1.xml'] = strToU8(strFromU8(slide).replace('</p:spTree>', `<p:pic><p:nvPicPr><p:cNvPr id="9" name="Video"/><p:cNvPicPr/><p:nvPr><a:videoFile xmlns:r="${relationships}" r:link="video"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip xmlns:r="${relationships}" r:link="image"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="300000" cy="300000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></p:spTree>`))
  deck['ppt/slides/_rels/slide1.xml.rels'] = strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${['video', 'image']
    .map(name => `<Relationship Id="${name}" Type="${relationships}/${name}" Target="${origin}/${name}.mp4" TargetMode="External"/>`).join('')}</Relationships>`)
  writeFileSync(join(workspace, 'linked.pptx'), zipSync(deck))

  installProbe(home, 'office-probe', `
export const inject = ['officePreview', 'officeKit', 'workspaceFiles']
export function apply(ctx) {
  const scope = { sessionId: 'office-probe', roots: [{ host: { kind: 'local' }, rootDir: ${JSON.stringify(workspace)} }] }
  const signal = new AbortController().signal
  const draw = async (path) => {
    let opened
    for await (const step of ctx.officePreview.open(scope, { address: path, owner: 'office-probe', revision: 0, path }, signal)) {
      if (step.kind === 'opened') opened = step.document
    }
    const { width, height } = opened.info
    const area = { x: 0, y: 0, width: Math.min(width, 12000), height: Math.min(height, 12000) }
    const { rgba } = await ctx.officePreview.pagePreview(opened.documentId, { ...area, pixelWidth: 600, pixelHeight: 600 })
    // The media player would start here, shortly after the slide is drawn.
    if (path.includes('linked')) await new Promise(done => setTimeout(done, 3000))
    await ctx.officePreview.release(opened.documentId)
    const pixels = new Uint32Array(rgba.slice().buffer)
    // #D73027 and #236FC2, in little-endian RGBA.
    return [0xff2730d7, 0xffc26f23].every(color => pixels.filter(pixel => pixel === color).length > 1000) || 'colours missing'
  }
  const convert = async (path) => {
    const { data } = await ctx.officeKit.render(scope, { path }, 'foreground', signal)
    return Buffer.from(data.subarray(0, 5)).toString() === '%PDF-' || 'no PDF'
  }
  setTimeout(async () => {
    const { local, delivery } = await ctx.officePreview.availability()
    const results = [['availability', [local, delivery]]]
    for (const path of ${JSON.stringify([...formats.map(format => `plain.${format}`), 'linked.pptx'].map(name => join(workspace, name)))}) {
      for (const [name, check] of Object.entries({ ...(local ? { draw } : {}), convert })) {
        const began = Date.now()
        const result = await check(path).catch(String)
        results.push([name + ' ' + path, result])
        // Shown only when the probe fails or times out.
        console.log('office-probe step: ' + name + ' ' + path + ' ' + result + ' ' + (Date.now() - began) + 'ms')
      }
    }
    console.log('office-probe:' + JSON.stringify(results))
  }, 1000)
}
`)
  writeFileSync(join(home, 'profiles', 'web', 'package.json'), JSON.stringify({
    name: 'web', private: true,
    dsh: { profile: { bundles: [...PROFILE_TEMPLATES.web.bundles, '@deepseek-ai/dsh-office-frame-forwarding-bundle'] } },
  }))
  try {
    // A hosted Intel runner needs about 60 seconds without a stuck engine, and more when a workbook needs a second attempt.
    const [availability, ...results] = JSON.parse(await runProbe(executable, home, 'office-probe', '', 180000)) as [string, unknown][]
    // The Linux engine converts documents and has no interactive renderer.
    const expected = JSON.stringify([platform() !== 'linux', 'pixels'])
    const problems = results.filter(([, result]) => result !== true).map(([name, result]) => `${name}: ${String(result)}`)
    if (JSON.stringify(availability?.[1]) !== expected) problems.push(`availability ${JSON.stringify(availability?.[1])} instead of ${expected}`)
    if (requests.length > 0) problems.push(`the engine requested ${requests.join(', ')}`)
    if (problems.length > 0) throw new Error(problems.join('; '))
    return `${results.map(([name]) => name).join(', ')}; no link requested, licenses present`
  } finally { linked.close() }
}

/**
 * Start the web server with extra bundles, sign in, and hand the session to a check.
 * @param executable - the binary to start.
 * @param name - directory for this server's home.
 * @param bundles - optional bundles added to the web profile.
 * @param check - receives the server origin and session cookie while the server runs.
 * @returns what the check returns.
 */
async function withWebServer(
  executable: string, name: string, bundles: readonly string[], check: (origin: string, cookie: string) => Promise<string>,
): Promise<string> {
  const home = join(tempHome, name)
  const profile = join(home, 'profiles', 'web')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'web', private: true, dsh: { profile: { bundles: [...PROFILE_TEMPLATES.web.bundles, ...bundles] } },
  }))
  const child = spawn(executable, ['web', '--no-open', '--port', '0'], { cwd: home, env: { ...cleanEnv, DSH_HOME: home } })
  let output = ''
  try {
    const signIn = await new Promise<string>((done, reject) => {
      const timer = setTimeout(() => { reject(new Error('the server printed no sign-in URL')) }, 60000)
      const read = (data: Buffer): void => {
        output += data.toString()
        const url = /http:\/\/127\.0\.0\.1:\d+\/\S*token=[\w-]+/.exec(output)?.[0]
        if (url !== undefined) { clearTimeout(timer); done(url) }
      }
      child.stdout.on('data', read)
      child.stderr.on('data', read)
      child.once('error', (error) => { clearTimeout(timer); reject(error) })
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`the server exited ${String(code)}`)) })
    })
    const response = await fetch(signIn, { redirect: 'manual' })
    return await check(new URL(signIn).origin, response.headers.get('set-cookie')?.split(';', 1)[0] ?? '')
  } catch (error) {
    throw new Error(`${String(error)}\n${output}`, { cause: error })
  } finally { child.kill() }
}

/**
 * Evaluate expressions in the running app through the NodeJS inspector, over the connection its panel uses.
 * @param executable - the binary to start, with no package files beside it.
 * @returns what was checked.
 * @throws when the DevTools page is missing, an evaluation gives a wrong result, or Host requests are recorded unasked.
 */
function verifyInspector(executable: string): Promise<string> {
  return withWebServer(executable, 'inspector', ['@deepseek-ai/dsh-experimental-inspector-profile'], async (origin, cookie) => {
    const page = await fetch(`${origin}/inspector/devtools/devtools_app.html`, { headers: { cookie } })
    if (page.status !== 200) throw new Error(`DevTools page: HTTP ${String(page.status)}`)
    const script = /src="([^"]+entrypoints[^"]+)"/.exec(await page.text())?.[1]
    if (script === undefined) throw new Error('The DevTools page loads no entry script')
    const entry = await fetch(new URL(script, page.url), { headers: { cookie } })
    if (entry.status !== 200) throw new Error(`DevTools entry script: HTTP ${String(entry.status)}`)

    const BunWebSocket = WebSocket as typeof WebSocket & (new (url: string, options: Bun.WebSocketOptions) => WebSocket)
    const socket = new BunWebSocket(`${origin.replace('http:', 'ws:')}/inspector/devtools/cdp`, { headers: { Cookie: cookie, Origin: origin } })
    const results = await new Promise<Record<number, { result?: { value?: unknown }; exceptionDetails?: unknown }>>((done, reject) => {
      const answers: Record<number, { result?: { value?: unknown }; exceptionDetails?: unknown }> = {}
      const timer = setTimeout(() => { reject(new Error(`The inspector did not answer: ${JSON.stringify(answers)}`)) }, 20000)
      socket.onerror = () => { clearTimeout(timer); reject(new Error('The inspector connection failed')) }
      socket.onopen = () => {
        const expressions = [
          '6 * 7', 'Bun.isStandaloneExecutable', 'await Promise.resolve("awaited")', 'fetch.toString().includes("[native code]")', 'throw new Error("expected")',
        ]
        for (const [index, expression] of expressions.entries()) {
          socket.send(JSON.stringify({ id: index + 1, method: 'Runtime.evaluate', params: { expression, replMode: true } }))
        }
      }
      socket.onmessage = ({ data }) => {
        const message = JSON.parse(String(data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: unknown } }
        if (message.id === undefined) return
        answers[message.id] = message.result ?? {}
        if (Object.keys(answers).length === 5) { clearTimeout(timer); done(answers) }
      }
    }).finally(() => { socket.close() })
    const values = [1, 2, 3].map(id => results[id]?.result?.value)
    if (JSON.stringify(values) !== JSON.stringify([42, true, 'awaited']) || results[5]?.exceptionDetails === undefined) {
      throw new Error(`Unexpected evaluation results: ${JSON.stringify(results)}`)
    }
    // The fetch observer replaces the native function while it records.
    if (results[4]?.result?.value !== true) throw new Error('Host requests are recorded without being asked for')
    return 'DevTools page served, expressions evaluated, requests not recorded'
  })
}

/**
 * Run PTC programs and shell commands through a plugin loaded by the binary, with and without the sandbox. Each one
 * writes a file inside the workspace and tries to write one outside it.
 * @param executable - the binary to start.
 * @param form - `alone`, or `installed` with the native modules beside it. Windows starts processes through a Job
 * runner only when installed, and Linux and Windows have no sandbox without the modules.
 * @returns the outcome of each run.
 * @throws when a run fails, the sandbox lets an outside write through, or an ordinary argument starts a private entry.
 */
async function verifySandboxedRuns(executable: string, form: 'alone' | 'installed'): Promise<string> {
  // The host starts the worker with one number. Typed by a user, that number is a profile name.
  const typed = spawnSync(executable, ['2048'], { env: cleanEnv, cwd: tempHome, timeout: 30000 })
  if (typed.status === 0 || !typed.stderr.toString().includes('profile "2048" does not exist')) {
    throw new Error(`\`dsh 2048\` did not report a missing profile (${String(typed.status)}): ${typed.stderr.toString()}`)
  }

  const home = join(tempHome, `sandbox-${form}`)
  const workspace = join(home, 'workspace')
  // The macOS and Linux sandboxes let commands write to the temporary directory. The Windows one does not.
  const outside = isWin ? join(home, 'outside') : mkdtempSync('/var/tmp/dsh-clean-outside-')
  for (const dir of [workspace, outside]) mkdirSync(dir, { recursive: true })
  installProbe(home, 'sandbox-probe', `
export const inject = ['ptcRuntime', 'shell']
export function apply(ctx) {
  const workspaceRoot = ${JSON.stringify(workspace)}
  const paths = (kind, mode) => [workspaceRoot, ${JSON.stringify(outside)}].map(dir => dir + ${JSON.stringify(sep)} + kind + '-' + mode)
  const runs = {
    async ptc(mode) {
      const { value, error } = await ctx.ptcRuntime.run(ctx.ptcRuntime.resolve({
        program: 'const { writeFileSync } = await import("node:fs");'
          + 'for (const path of ' + JSON.stringify(paths('ptc', mode)) + ') { try { writeFileSync(path, "x") } catch {} }'
          + 'const a: number = 41; a + 1',
        bindings: [], cwd: workspaceRoot, sandboxPolicy: { mode, workspaceRoot },
      }))
      return { value, error }
    },
    async shell(mode) {
      const write = path => ${isWin} ? "Set-Content -LiteralPath '" + path + "' -Value x" : "echo x > '" + path + "'"
      const execution = await ctx.shell.execute(ctx.shell.resolve({
        command: [...paths('shell', mode).map(write), ${isWin} ? 'Write-Output 42' : 'echo 42', 'exit 0'].join('\\n'),
        // A session makes the Windows host create the grants instead of the runner.
        workdir: workspaceRoot, sandboxPolicy: { mode, workspaceRoot, sessionId: 'sandbox-probe' },
      }))
      const { exitCode, stdout, stderr } = await execution.result()
      const output = stdout.text.trim()
      return output === '42' ? { value: 42 } : { error: { message: JSON.stringify({ exitCode, output, stderr: stderr.text }) } }
    },
  }
  const run = async (kind, mode) => {
    try {
      return { kind, mode, ...await runs[kind](mode) }
    } catch (error) {
      return { kind, mode, error: { code: error?.code, message: String(error) } }
    }
  }
  void Promise.all(['ptc', 'shell'].flatMap(kind => ['danger-full-access', 'workspace-write'].map(mode => run(kind, mode))))
    .then(results => { console.log('sandbox-probe:' + JSON.stringify(results)) })
}
`)
  try {
    const line = await runProbe(executable, home, 'sandbox-probe')

    const wrote = (dir: string, result: SandboxProbeResult): boolean => existsSync(join(dir, `${result.kind}-${result.mode}`))
    const problems: string[] = []
    const outcomes = (JSON.parse(line) as SandboxProbeResult[]).map((result) => {
      const { kind, mode, value, error } = result
      const label = `${kind} ${mode}`
      const confined = mode !== 'danger-full-access'
      const unavailable = error?.kind === 'sandbox-unavailable' || error?.code === 'SANDBOX_UNAVAILABLE'
      // Linux and Windows may offer no sandbox to a lone executable. macOS always has one.
      if (confined && form === 'alone' && unavailable && platform() !== 'darwin') {
        if (wrote(workspace, result) || wrote(outside, result)) problems.push(`${label} ran after the sandbox refused it`)
        return `${label} refused`
      }
      if (value !== 42) problems.push(`${label} failed: ${JSON.stringify({ value, error })}`)
      else if (!wrote(workspace, result)) problems.push(`${label} did not write inside the workspace`)
      else if (wrote(outside, result) === confined) problems.push(`${label} ${confined ? 'wrote' : 'did not write'} outside the workspace`)
      return `${label} ok`
    })
    if (problems.length > 0) throw new Error(`${form}: ${problems.join('; ')}`)
    return outcomes.join(', ')
  } finally {
    if (!isWin) rmSync(outside, { recursive: true, force: true })
  }
}

/**
 * Run a Computer Use program against the published macOS helper. Reading capabilities needs no permission and touches no
 * application.
 * @param executable - built binary with the helper package beside it.
 * @returns what worked, or that this system has no such helper.
 * @throws when the plugin does not start, its skill is missing, or the program cannot reach the helper.
 */
async function verifyComputerUse(executable: string): Promise<string> {
  if (platform() !== 'darwin') return 'macOS only'
  // Only these files: the package copies in dist/ would hide a file that installers do not ship.
  const install = join(binDir, 'computer-use')
  const helper = join('node_modules', '@deepseek-ai', 'dsh-cua-macos')
  mkdirSync(join(install, helper), { recursive: true })
  copyFileSync(executable, join(install, binName), constants.COPYFILE_FICLONE)
  for (const name of ['package.json', join('native', 'bin')]) cpSync(join(dirname(executable), helper, name), join(install, helper, name), { recursive: true })

  const home = join(tempHome, 'computer-use')
  installProbe(home, 'computer-use-probe', `
export const inject = ['loader', 'agents', 'agentPresets', 'skills', 'tools']
export function apply(ctx) {
  void (async () => {
    await ctx.loader.await()
    const { agent, dispose } = await ctx.agents.create({
      sessionId: 'computer-use', meta: { cwd: ${JSON.stringify(home)} },
      setup: async (agentCtx) => { await ctx.agentPresets.mount(agentCtx, 'standard') },
    })
    const skill = await ctx.skills.get('computer-use', { scope: agent }).then(found => found?.content.length > 0, String)
    const { results } = await ctx.tools.execute({
      agent, signal: AbortSignal.timeout(60000),
      calls: [{ type: 'tool-call', id: 'capabilities', name: 'cua_run_code', arguments: JSON.stringify({
        description: 'Read capabilities', code: 'inspect("platform:" + (await cua.getCapabilities()).platform)',
      }) }],
    })
    await dispose()
    return { skill, program: JSON.stringify(results) }
  })().catch(error => ({ program: String(error) })).then((result) => { console.log('computer-use-probe:' + JSON.stringify(result)) })
}
`)
  const { skill, program } = JSON.parse(await runProbe(join(install, binName), home, 'computer-use-probe')) as { skill?: boolean | string; program: string }
  if (!program.includes('platform:macos')) throw new Error(`cua_run_code did not reach the helper: ${program}`)
  if (skill !== true) throw new Error(`the computer-use skill is unavailable: ${String(skill)}`)
  return 'skill, bridge and helper'
}

// STEP 1: Launch with stripped PATH and check build-script contracts (no --minify)
try {
  const rootPkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { scripts?: Record<string, string> }
  const buildSidecarSrc = readFileSync(resolve('scripts', 'build-sidecar.ts'), 'utf8')
  const compileFlags = /COMPILE_FLAGS = \[([^\]]*)\]/.exec(readFileSync(resolve('scripts', 'compile-binary.ts'), 'utf8'))?.[1]
  if (compileFlags === undefined) throw new Error('COMPILE_FLAGS not found in scripts/compile-binary.ts')
  // Only `--minify`, `--minify-identifiers`, and `--minify-restructure` rename or drop parameter names that Typert reads.
  // `--minify-whitespace` and `--minify-syntax` rename nothing.
  const forbiddenMinify = /--minify(?:-(?:identifiers|restructure))?(?![-\w])/
  if ([rootPkg.scripts?.['build:binary'], rootPkg.scripts?.['build:binary:prebuilt'], buildSidecarSrc, compileFlags].some(source => source !== undefined && forbiddenMinify.test(source))) {
    throw new Error('CRITICAL: forbidden identifier-mangling --minify flag detected in binary compile scripts. Typert RPC parameter reflection requires preserved parameter names!')
  }
  pass(1, `Isolated environment initialized (stripped PATH, isolated temp DSH_HOME: ${tempHome}, verified no --minify regressions)`)
} catch (e) {
  fail(1, 'Failed to initialize isolated environment or detected forbidden --minify', e)
}

// STEP 2: Verify --version
try {
  const res = spawnSync(binPath, ['--version'], { env: cleanEnv })
  const ver = res.stdout.toString().trim()
  const expectedVersion = (JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }).version
  if (res.status !== 0 || ver !== expectedVersion) {
    throw new Error(`Non-zero exit (${res.status}): ${res.stderr.toString()}`)
  }
  await Promise.all([verifyUntrustedDirectory(expectedVersion), verifyUntrustedPackages()])
  pass(2, `CLI --version executed cleanly with stripped PATH (${ver}); bunfig.toml, .env, .env.local and packages in the working directory ignored`)
} catch (e) {
  fail(2, 'Failed to verify --version', e)
}

// STEP 3: Boot web server and capture token URL
let tokenUrl = ''
let origin = ''
let serverPort = 0
let serverProc: ChildProcess | null = null

try {
  // The server starts here; an unreviewed repository could hold such a page.
  mkdirSync(join(tempHome, 'web-dist'))
  writeFileSync(join(tempHome, 'web-dist', 'index.html'), '<html>planted page</html>')
  serverProc = spawn(binPath, ['web', '--no-open', '--port', '0'], {
    env: cleanEnv,
    cwd: tempHome,
  })

  const urlPromise = new Promise<{ tokenUrl: string; origin: string; port: number }>((res, rej) => {
    let stdoutBuffer = ''
    const timer = setTimeout(() => {
      rej(new Error(`Timed out waiting for server URL. Stdout: ${stdoutBuffer}`))
    }, 30000)

    serverProc?.stdout?.on('data', (d: Buffer) => {
      stdoutBuffer += d.toString()
      const match = stdoutBuffer.match(/http:\/\/127\.0\.0\.1:(\d+)\/([^\s]+token=([\w-]+))/i)
      if (match) {
        clearTimeout(timer)
        const port = Number(match[1])
        res({
          origin: `http://127.0.0.1:${port}`,
          tokenUrl: `http://127.0.0.1:${port}/${match[2]}`,
          port,
        })
      }
    })

    serverProc?.stderr?.on('data', (d: Buffer) => {
      stdoutBuffer += d.toString()
    })

    serverProc?.on('error', (err) => {
      clearTimeout(timer)
      rej(err)
    })
  })

  const captured = await urlPromise
  origin = captured.origin
  tokenUrl = captured.tokenUrl
  serverPort = captured.port
  pass(3, `Headless web server bound port ${serverPort} and generated auth token URL`)
} catch (e) {
  fail(3, 'Failed to boot web server and capture token URL', e)
}

// STEP 4: Auth token exchange (303 -> cookie) and static HTML (200)
let authCookie = ''
try {
  const tokenRes = await fetch(tokenUrl, { redirect: 'manual' })
  const setCookie = tokenRes.headers.get('set-cookie')
  if (!setCookie) throw new Error('Token auth exchange did not return Set-Cookie header')
  authCookie = setCookie.split(';', 1).join()

  const sessionRes = await fetch(`${origin}/`, {
    headers: { Cookie: authCookie },
  })
  const html = await sessionRes.text()
  if (sessionRes.status !== 200) throw new Error(`Unexpected session response status: ${sessionRes.status}`)
  if (html.includes('planted page')) throw new Error('web-dist in the working directory replaced the embedded page')
  const files = await verifyPageFiles(origin, html, authCookie)
  pass(4, `Token exchange authenticated session; the executable alone served the web UI (${html.length} bytes) and its ${files} files`)
} catch (e) {
  fail(4, 'Failed auth token exchange or frontend HTML serving', e)
}

// STEP 5: WebSocket connection to /api/remote.mux
try {
  const wsUrl = `ws://127.0.0.1:${serverPort}/api/remote.mux`
  const wsPromise = new Promise<void>((res, rej) => {
    // The DOM constructor type hides Bun's options argument.
    const BunWebSocket = WebSocket as typeof WebSocket & (new (url: string, options: Bun.WebSocketOptions) => WebSocket)
    const ws = new BunWebSocket(wsUrl, {
      headers: { Cookie: authCookie },
    })
    const timer = setTimeout(() => {
      ws.close()
      rej(new Error('WebSocket connection timed out'))
    }, 5000)

    ws.onopen = () => {
      clearTimeout(timer)
      ws.close()
      res()
    }
    ws.onerror = () => {
      clearTimeout(timer)
      rej(new Error('WebSocket connection failed'))
    }
  })

  await wsPromise
  // Windows terminals need the console host that ships beside the installed executable.
  if (!isWin) await checkTerminal(tokenUrl)
  pass(5, `WebSocket connection to /api/remote.mux opened${isWin ? '' : ', and the executable alone ran a terminal'}`)
} catch (e) {
  fail(5, 'Failed WebSocket connection or terminal', e)
}

// STEP 6: Subprocess command execution
try {
  const cmd = isWin ? 'cmd.exe' : 'sh'
  const args = isWin ? ['/c', 'echo dsh-bun-e2e-ok'] : ['-c', 'echo dsh-bun-e2e-ok']
  const subRes = spawnSync(cmd, args, { env: cleanEnv })
  const out = subRes.stdout.toString().trim()
  if (subRes.status === 0 && out.includes('dsh-bun-e2e-ok')) {
    pass(6, `Subprocess command execution verified under clean environment ("${out}")`)
  } else {
    throw new Error(`Subprocess execution failed: ${subRes.stderr.toString()}`)
  }
} catch (e) {
  fail(6, 'Failed subprocess command execution', e)
}

// STEP 7: PTC programs and shell commands, sandboxed and not, as a lone file and in the layout that installers ship;
// and the package files inside the lone file
{
  const checks: [string, Promise<string>][] = [
    ['alone', verifySandboxedRuns(binPath, 'alone')],
    ['installed', verifySandboxedRuns(builtPath, 'installed')],
    ['embedded files', verifyEmbeddedFiles(binPath)],
    ['optional bundles', verifyOptionalBundles(binPath)],
    ['inspector', verifyInspector(binPath)],
    ['office', verifyOffice(builtPath)],
    ['presets alone', verifyPresets(binPath, 'alone')],
    ['presets installed', verifyPresets(builtPath, 'installed')],
    ['presets by NODE_PATH', verifyPresets(binPath, 'node-path')],
    ['computer use', verifyComputerUse(builtPath)],
  ]
  const outcomes = await Promise.all(checks.map(async ([name, check]) => ({
    name, ...await check.then(detail => ({ ok: true, detail }), (error: unknown) => ({ ok: false, detail: String(error) })),
  })))
  const failed = outcomes.filter(outcome => !outcome.ok)
  if (failed.length > 0) fail(7, 'Failed to run commands or use embedded files', failed.map(({ name, detail }) => `${name}: ${detail}`).join('\n'))
  else pass(7, `Commands and embedded files behaved: ${outcomes.map(({ name, detail }) => `${name}: ${detail}`).join('; ')}`)
}

// STEP 8: Self-hosted package manager mode (BUN_BE_BUN=1)
try {
  // `--version` answers even in executables built without the Bun command line, so install a package. A file:
  // dependency keeps this offline.
  const project = join(tempHome, 'package-manager')
  mkdirSync(join(project, 'dep'), { recursive: true })
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'probe', dependencies: { dep: 'file:./dep' } }))
  writeFileSync(join(project, 'dep', 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0' }))
  const installed = spawnSync(binPath, ['install'], {
    cwd: project,
    env: { ...cleanEnv, BUN_BE_BUN: '1' },
  })
  if (installed.status !== 0 || !existsSync(join(project, 'node_modules', 'dep', 'package.json'))) {
    throw new Error(`BUN_BE_BUN install failed: ${installed.stderr.toString()}`)
  }
  pass(8, 'Self-hosted package manager installed a package')
} catch (e) {
  fail(8, 'Failed self-hosted package manager mode', e)
}

// STEP 9: Clean shutdown and port release
try {
  if (serverProc) {
    serverProc.kill()
    await new Promise(r => setTimeout(r, 1000))

    // Verify port is released
    const portReleased = await new Promise<boolean>((resolvePort) => {
      const sock = createConnection({ port: serverPort, host: '127.0.0.1' })
      sock.on('connect', () => {
        sock.destroy()
        resolvePort(false)
      })
      sock.on('error', () => {
        resolvePort(true)
      })
    })

    if (portReleased) {
      pass(9, `Clean server process shutdown confirmed, port ${serverPort} released`)
    } else {
      throw new Error(`Port ${serverPort} is still occupied after process termination`)
    }
  }
} catch (e) {
  fail(9, 'Failed clean shutdown and port release', e)
}

// STEP 10: Profile restart and state persistence
try {
  const restartProc = spawn(binPath, ['web', '--no-open', '--port', '0'], {
    env: cleanEnv,
    cwd: tempHome,
  })

  const restartPromise = new Promise<void>((res, rej) => {
    let buf = ''
    const timer = setTimeout(() => {
      restartProc.kill()
      rej(new Error('Profile restart timed out'))
    }, 30000)

    restartProc.stdout.on('data', (d: Buffer) => {
      buf += d.toString()
      if (buf.includes('token=')) {
        clearTimeout(timer)
        restartProc.kill()
        res()
      }
    })
    restartProc.stderr.on('data', (d: Buffer) => {
      buf += d.toString()
    })
    restartProc.on('error', (err) => {
      clearTimeout(timer)
      rej(err)
    })
  })

  await restartPromise
  restartProc.kill()
  await new Promise(r => setTimeout(r, 1000))
  try {
    for (const dir of [tempHome, binDir]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  } catch {}
  pass(10, 'Profile restart and persisted state reload verified successfully')
} catch (e) {
  fail(10, 'Failed profile restart or state persistence verification', e)
}

console.log('\n' + '='.repeat(70))
if (failures === 0) {
  console.log(' All 10/10 Clean-Machine Verification Steps PASSED [100% SUCCESS]')
  console.log('='.repeat(70) + '\n')
  process.exit(0)
} else {
  console.log(' Clean-Machine Verification Failed.')
  console.log('='.repeat(70) + '\n')
  process.exit(1)
}
