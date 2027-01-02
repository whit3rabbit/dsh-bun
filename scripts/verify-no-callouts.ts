/**
 * Boot the shipped profiles and fail on any outbound request.
 *
 * The privacy layers are a denylist, so a plugin added by an upstream sync is on by
 * default. Each profile runs with a fresh home and a proxy that records and refuses
 * every request. Connections that ignore the proxy variables are not seen.
 *
 * `desktop` starts the binary as the Tauri shell does, in an empty directory like an installed app. Its window can
 * also load remote content by itself, so its page must carry the policy that forbids that.
 *
 * `headless` answers one message from a mock model on loopback, so work that starts with a conversation, such as
 * session titles and telemetry, is included. A `DEEPSEEK_API_KEY` is set there, because one left in a user's
 * environment must not turn anything on.
 *
 * Usage: `bun scripts/verify-no-callouts.ts`, after `bun run build:binary`.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { MOCK_REPLY, mockModelPatch, serveMockModel, SIDECAR_ARGS, SIDECAR_ENV } from './desktop-shell.ts'

const root = resolve(import.meta.dir, '..')
const binary = join(root, 'dist', process.platform === 'win32' ? 'dsh-bun.exe' : 'dsh-bun')
/** Time each profile stays up, so work scheduled shortly after boot is included. */
const OBSERVE_MS = 12_000
/**
 * Limit for `web` and `desktop` to print their address. Their observation starts then, because a busy CI runner
 * can need more than `OBSERVE_MS` to boot.
 */
const STARTUP_MS = 60_000
const ADDRESS = /dsh web: (http:\/\/\S+)/u
const source = [process.execPath, join(root, 'apps/cli/src/bin.ts')]
/**
 * Launch command of each profile that serves until stopped. The binary embeds only the `web` and `headless`
 * bundles, so the others run from source.
 */
const PROFILES: Record<string, string[]> = {
  'web': [binary, 'web', '--no-open', '--port', '0'],
  'desktop': [binary, ...SIDECAR_ARGS],
  'acp': [...source, '--profile', 'acp'],
  'sdk': [...source, '--profile', 'sdk'],
  'sdk-preset': [...source, '--profile', 'sdk-preset'],
  'sdk-minimal': [...source, '--profile', 'sdk-minimal'],
}

/** Start a proxy that records the target of each request and refuses it. */
async function recordingProxy(): Promise<{ url: string; requests: string[]; close: () => void }> {
  const requests: string[] = []
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy())
    socket.once('data', (data) => {
      requests.push(data.toString('latin1').split('\r\n', 1)[0] ?? '')
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
    })
  })
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${String(port)}`, requests, close: () => { server.close() } }
}

/**
 * Check the policy of the page the desktop window opens.
 * @param output - the sidecar's standard output so far.
 * @returns why the page is not acceptable, or undefined.
 */
async function pagePolicyFailure(output: string): Promise<string | undefined> {
  const url = ADDRESS.exec(output)?.[1]
  if (url === undefined) return 'printed no address'
  const login = await fetch(url, { redirect: 'manual' })
  const page = await fetch(new URL('/', url), { headers: { cookie: login.headers.get('set-cookie')?.split(';')[0] ?? '' } })
  const policy = page.headers.get('content-security-policy')
  if (!page.ok) return `answered HTTP ${String(page.status)} for its page`
  // One directive covers every resource type only while no other `*-src` directive overrides it.
  if (policy === null || !policy.includes("default-src 'self'") || /https:|\s\*(?:[\s;]|$)/u.test(policy)) {
    return `lets its page load remote content; policy: ${String(policy)}`
  }
  return undefined
}

/** Environment of a user who has never run the app, with every request sent to the recorder. */
function freshEnv(home: string, proxyUrl: string): Record<string, string | undefined> {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:DSH_|DEEPSEEK_|no_proxy$)/iu.test(key)))
  return {
    ...inherited, HOME: home, USERPROFILE: home, DSH_HOME: join(home, '.dsh'),
    HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, ALL_PROXY: proxyUrl,
    http_proxy: proxyUrl, https_proxy: proxyUrl, all_proxy: proxyUrl,
    NO_PROXY: 'localhost,127.0.0.1,::1',
  }
}

/** Answer one message with the mock model and return the requests attempted besides those to the model. */
async function observeMessage(): Promise<{ requests: string[]; failure?: string }> {
  const home = mkdtempSync(join(tmpdir(), 'dsh-no-callouts-'))
  const proxy = await recordingProxy()
  const model = serveMockModel()
  try {
    const patch = join(home, 'mock.patch.yml')
    writeFileSync(patch, mockModelPatch(model.port ?? 0))
    const child = Bun.spawn([binary, '--profile', 'headless', '--patch', patch, 'hello'], {
      cwd: home, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 60_000,
      env: { ...freshEnv(home, proxy.url), MOCK_KEY: 'mock', DEEPSEEK_API_KEY: 'sk-not-a-real-key' },
    })
    const [output, log, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    const answered = code === 0 && output.includes(MOCK_REPLY)
    return { requests: proxy.requests, ...answered ? {} : { failure: `did not answer a message (exit ${String(code)}):\n${output}${log.slice(-2000)}` } }
  } finally {
    await model.stop(true)
    proxy.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

/** Boot one profile and return the requests it attempted, or why it did not stay up. */
async function observe(name: string, command: string[]): Promise<{ requests: string[]; failure?: string }> {
  const desktop = name === 'desktop'
  const printsAddress = desktop || name === 'web'
  const home = mkdtempSync(join(tmpdir(), 'dsh-no-callouts-'))
  const proxy = await recordingProxy()
  // A pipe that stays open keeps the stdio profiles serving.
  const child = Bun.spawn(command, {
    // Bun reads bunfig.toml, which turns off package auto-install, from the working directory.
    cwd: desktop ? home : root, stdin: 'pipe', stdout: printsAddress ? 'pipe' : 'ignore', stderr: 'pipe',
    env: { ...freshEnv(home, proxy.url), ...(desktop ? SIDECAR_ENV : {}) },
  })
  const stderr = new Response(child.stderr).text()
  let output = ''
  if (printsAddress) {
    void (async () => {
      const decoder = new TextDecoder()
      for await (const chunk of child.stdout as ReadableStream<Uint8Array>) output += decoder.decode(chunk, { stream: true })
    })()
  }
  try {
    const deadline = Date.now() + STARTUP_MS
    while (printsAddress && !ADDRESS.test(output) && child.exitCode === null && Date.now() < deadline) await Bun.sleep(100)
    const started = !printsAddress || ADDRESS.test(output)
    const exited = await Promise.race([child.exited, Bun.sleep(started ? OBSERVE_MS : 0)])
    const policyFailure = desktop && exited === undefined ? await pagePolicyFailure(output) : undefined
    const requests = [...proxy.requests]
    child.kill()
    const log = await stderr
    // A profile whose bundle did not load can stay up without exercising any of its rows.
    if (exited !== undefined) return { requests, failure: `exited with ${String(exited)} during boot:\n${log.slice(-2000)}` }
    if (log.includes('skipping profile bundle')) return { requests, failure: `did not load its bundle:\n${log.slice(-2000)}` }
    if (!started) return { requests, failure: `printed no address within ${String(STARTUP_MS / 1000)} seconds:\n${log.slice(-2000)}` }
    if (policyFailure !== undefined) return { requests, failure: policyFailure }
    return { requests }
  } finally {
    child.kill()
    await child.exited
    proxy.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

/** Fail unless a fetch made by the binary's own runtime reaches the proxy, so a bypassed recorder cannot pass as a quiet profile. */
async function checkRecorder(): Promise<void> {
  const proxy = await recordingProxy()
  const child = Bun.spawn([binary, '-e', "await fetch('https://recorder.invalid').catch(() => {})"], {
    stdout: 'ignore', stderr: 'ignore',
    env: { ...process.env, BUN_BE_BUN: '1', HTTPS_PROXY: proxy.url, https_proxy: proxy.url },
  })
  await child.exited
  proxy.close()
  if (!proxy.requests.some(line => line.includes('recorder.invalid'))) throw new Error('a request made by the binary did not reach the recording proxy')
}

if (!existsSync(binary)) {
  console.error(`[-] ${binary} is missing; run \`bun run build:binary\` first.`)
  process.exit(1)
}
await checkRecorder()
const results = await Promise.all([
  ...Object.entries(PROFILES).map(async ([name, command]) => ({ name, ...await observe(name, command) })),
  observeMessage().then(result => ({ name: 'headless', ...result })),
])
let failed = false
for (const { name, requests, failure } of results) {
  if (failure !== undefined) console.error(`[-] ${name}: ${failure}`)
  if (requests.length > 0) console.error(`[-] ${name}: ${String(requests.length)} outbound request(s)\n    ${[...new Set(requests)].join('\n    ')}`)
  if (failure === undefined && requests.length === 0) console.log(`[+] ${name}: no outbound requests`)
  else failed = true
}
process.exit(failed ? 1 : 0)
