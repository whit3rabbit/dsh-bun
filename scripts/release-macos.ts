/**
 * Builds the Apple silicon release files, or with `--intel` the Intel ones, for an
 * existing tag on this Mac and, with `--publish`, adds them to that tag's GitHub Release.
 * GitHub's hosted macOS runners are often unavailable, which leaves releases without them.
 *
 * Usage: bun run release:macos <tag> [--intel] [--publish]
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { CUA_HELPER_PACKAGE, verifyMacosCuaHelper } from './macos-cua-helper.ts'
import { MOCK_REPLY, mockModelPatch, serveMockModel, SIDECAR_ENV } from './desktop-shell.ts'

const intel = process.argv.includes('--intel')
const TRIPLE = intel ? 'x86_64-apple-darwin' : 'aarch64-apple-darwin'
const ARCH = intel ? 'x86_64' : 'arm64'
const root = resolve(import.meta.dir, '..')

function run(cmd: string, args: string[], cwd = root, env: Record<string, string> = {}): void {
  execFileSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } })
}

function read(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, { cwd: root, encoding: 'utf8' }).trim()
}

/**
 * Fails when a binary targets another CPU, or contains this user's home directory or one of `buildPaths`.
 * @param path - binary to check.
 * @param buildPaths - directories of this build, which would make the binary differ from one built elsewhere.
 */
function checkBinary(path: string, buildPaths: string[] = []): void {
  const archs = read('lipo', ['-archs', path])
  if (archs !== ARCH) throw new Error(`${path} is built for ${archs}, expected ${ARCH}`)
  const bytes = readFileSync(path)
  const found = [homedir(), ...buildPaths].find(directory => bytes.includes(directory))
  if (found !== undefined) throw new Error(`${path} contains the path ${found}`)
}

/** Fails unless the binary starts, accepts its own access token, serves the web UI and answers an API call. */
async function checkStartup(cli: string, src: string): Promise<void> {
  const home = join(src, '.dsh-home')
  mkdirSync(home)
  const server = Bun.spawn([cli, 'web', '--no-open', '--port', '0'], {
    cwd: home,
    env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1' },
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const timeout = setTimeout(() => { server.kill() }, 60_000)
  try {
    let output = ''
    let url: string | undefined
    const decoder = new TextDecoder()
    for await (const chunk of server.stdout) {
      output += decoder.decode(chunk, { stream: true })
      url = /http:\/\/127\.0\.0\.1:\d+\/\?token=\S+(?=\s)/.exec(output)?.[0]
      if (url) break
    }
    if (!url) throw new Error(`The binary printed no address:\n${output}`)
    const login = await fetch(url, { redirect: 'manual' })
    const cookie = login.headers.get('set-cookie')?.split(';')[0]
    if (!cookie) throw new Error(`The access token was rejected with HTTP ${login.status}`)
    const page = await fetch(new URL('/', url), { headers: { cookie } })
    const html = await page.text()
    if (!page.ok || !html.includes('<script')) throw new Error(`The web UI answered HTTP ${page.status}: ${html.slice(0, 200)}`)
    // A binary whose embedded API definitions fail to load still serves the page, but every call from it fails.
    const method = 'llm/listProviders'
    const call = await fetch(new URL(`/api/${method}`, url), {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'release-check', method, payload: { args: {} } }),
    })
    const reply = await call.text()
    if (!call.ok || !reply.includes('"ok":true')) throw new Error(`${method} answered HTTP ${call.status}: ${reply.slice(0, 300)}`)
    console.log('The signed binary starts, serves the web UI and answers API calls')
  } finally {
    clearTimeout(timeout)
    server.kill()
    await server.exited
  }
}

/** Fails unless the binary answers a message. Every session loads a native module, which the page and API calls do not. */
async function checkMessage(cli: string, src: string): Promise<void> {
  const home = join(src, '.dsh-message-home')
  mkdirSync(home)
  const model = serveMockModel()
  try {
    const patch = join(home, 'mock.patch.yml')
    writeFileSync(patch, mockModelPatch(model.port ?? 0))
    const child = Bun.spawn([cli, '--profile', 'headless', '--patch', patch, 'hello'], {
      cwd: home,
      env: { ...process.env, ...SIDECAR_ENV, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', MOCK_KEY: 'mock' },
      stdout: 'pipe', stderr: 'pipe', timeout: 60_000,
    })
    const [output, errors] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
    if (await child.exited !== 0 || !output.includes(MOCK_REPLY)) throw new Error(`The app could not answer a message:\n${output}${errors}`)
    console.log('The signed binary answers a message')
  } finally {
    await model.stop(true)
  }
}

async function build(tag: string, src: string, out: string): Promise<string[]> {
  const pinned = /bun-version:\s*([\d.]+)/.exec(readFileSync(join(src, '.github/workflows/release.yml'), 'utf8'))?.[1]
  if (pinned !== Bun.version) throw new Error(`${tag} is released with Bun ${pinned}, this is Bun ${Bun.version}`)

  const env = {
    // Same reason as release.yml: builds must not report to the production telemetry endpoint.
    DSH_TELEMETRY_DISABLED: '1',
    TARGET_TRIPLE: TRIPLE,
    BUN_TARGET: intel ? 'bun-darwin-x64' : 'bun-darwin-aarch64',
    // Skips the Finder automation that otherwise styles the disk image window.
    CI: 'true',
    // Ad-hoc signature: macOS reports downloaded arm64 apps without a valid one as damaged.
    APPLE_SIGNING_IDENTITY: '-',
    RUSTFLAGS: `--remap-path-prefix=${homedir()}=/home`,
  }
  run('bun', ['install', '--frozen-lockfile'], src, env)
  run('bun', ['run', 'build:sidecar'], src, env)
  const desktop = join(src, 'apps/desktop')
  run('cargo', ['tauri', 'build', '--target', TRIPLE], desktop, env)

  const release = join(desktop, 'src-tauri/target', TRIPLE, 'release')
  const bundle = join(release, 'bundle')
  // The copy in the app is signed as a part of it, and does not verify alone.
  const window = join(release, 'dsh-desktop')
  const app = readdirSync(join(bundle, 'macos')).find(name => name.endsWith('.app'))
  const dmg = readdirSync(join(bundle, 'dmg')).find(name => name.endsWith('.dmg'))
  if (!app || !dmg) throw new Error(`Tauri produced no app or disk image in ${bundle}`)

  const contents = join(bundle, 'macos', app, 'Contents')
  const cli = join(contents, 'MacOS/dsh-bun')
  const rg = join(contents, 'Resources/binaries/rg')
  for (const path of [cli, rg]) checkBinary(path, [src])
  // The desktop binary records its source directory on purpose; see CARGO_MANIFEST_DIR in main.rs.
  for (const path of [window, join(contents, 'MacOS/dsh-desktop')]) checkBinary(path)
  run('codesign', ['--verify', '--deep', '--strict', join(bundle, 'macos', app)])
  // Tauri signs the app around the helper. Signing the helper again would drop the permissions users granted it.
  verifyMacosCuaHelper(join(contents, 'node_modules', CUA_HELPER_PACKAGE, 'native/bin', `darwin-${intel ? 'x64' : 'arm64'}`))
  run('hdiutil', ['verify', '-quiet', join(bundle, 'dmg', dmg)])
  // Runs the signed copy from the app, because signing can remove the JIT permission Bun needs.
  await checkStartup(cli, src)
  await checkMessage(cli, src)

  // GitHub turns spaces and parentheses into dots, as in the files the release workflow uploads.
  const name = dmg.replace(/[^\w.-]+/g, '.')
  const files = {
    dmg: join(out, name),
    app: join(out, name.replace(/\.dmg$/, '.app.tar.gz')),
    cli: join(out, `dsh-bun-${TRIPLE}`),
    rg: join(out, `rg-${TRIPLE}`),
    window: join(out, `dsh-desktop-${TRIPLE}`),
  }
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  cpSync(join(bundle, 'dmg', dmg), files.dmg)
  run('tar', ['-czf', files.app, '-C', join(bundle, 'macos'), app])
  cpSync(cli, files.cli)
  cpSync(rg, files.rg)
  cpSync(window, files.window)
  const archive = `dsh-runtime-${TRIPLE}.tar.gz`
  run('bun', ['scripts/package-runtime.ts', TRIPLE, out], src, env)
  run('bun', ['scripts/verify-runtime-archive.ts', join(out, archive)], src, env)
  return [...Object.values(files), join(out, archive), join(out, `${archive}.sha256`)]
}

async function main(): Promise<void> {
  const [tag, ...flags] = process.argv.slice(2)
  if (!tag || tag.startsWith('-') || flags.some(flag => flag !== '--intel' && flag !== '--publish')) {
    throw new Error('Usage: bun run release:macos <tag> [--intel] [--publish]')
  }
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Run this on an Apple silicon Mac')

  // gh would otherwise pick the upstream repository of this fork.
  const repo = /github\.com[:/](.+?)(?:\.git)?$/.exec(read('git', ['remote', 'get-url', 'origin']))?.[1]
  if (!repo) throw new Error('The origin remote is not a GitHub repository')
  const commit = read('git', ['rev-parse', '--verify', `refs/tags/${tag}^{commit}`])
  const published = read('gh', ['api', `repos/${repo}/commits/${encodeURIComponent(tag)}`, '--jq', '.sha'])
  if (commit !== published) throw new Error(`Local tag ${tag} is ${commit}, but ${repo} has ${published}`)

  const out = join(root, '.artifacts/release', tag, ARCH)
  // The per-user temporary directory: the desktop binary records its build path and looks for it at startup.
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-release-')))
  const src = join(temp, 'src')
  let files: string[]
  try {
    run('git', ['worktree', 'add', '--detach', src, commit])
    files = await build(tag, src, out)
  } finally {
    if (existsSync(src)) run('git', ['worktree', 'remove', '--force', src])
    rmSync(temp, { recursive: true, force: true })
  }

  console.log(`\nBuilt and checked ${tag}:\n${files.join('\n')}`)
  if (flags.includes('--publish')) run('gh', ['release', 'upload', tag, ...files, '--repo', repo])
  else console.log('\nNothing was uploaded. Add --publish to upload.')
}

await main()
