/**
 * Package a complete CLI for one target: the executable, ripgrep and the native modules that a compiled executable
 * loads from `node_modules` beside itself. Terminals and image attachments fail without those modules. So does the
 * Landlock sandbox on Linux, which then refuses every shell command. The Docker images are built from the Linux archives.
 *
 * Usage: `bun scripts/package-runtime.ts <triple> <output directory>`, after `build:client` and `build:web`.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { CUA_HELPER_PACKAGE } from './macos-cua-helper.ts'

/** Supported Rust target triples, with their Bun compile target and npm platform name. */
const TARGETS: Readonly<Record<string, { bun: string; npm: string }>> = {
  'x86_64-unknown-linux-gnu': { bun: 'bun-linux-x64', npm: 'linux-x64' },
  'aarch64-unknown-linux-gnu': { bun: 'bun-linux-arm64', npm: 'linux-arm64' },
  'x86_64-apple-darwin': { bun: 'bun-darwin-x64', npm: 'darwin-x64' },
  'aarch64-apple-darwin': { bun: 'bun-darwin-arm64', npm: 'darwin-arm64' },
  'x86_64-pc-windows-msvc': { bun: 'bun-windows-x64', npm: 'win32-x64' },
}

/**
 * Files without which a feature fails on a platform.
 * @param npm - npm platform name, such as `linux-x64`.
 * @returns paths inside `node_modules`.
 */
function requiredFiles(npm: string): string[] {
  const pty = `node-pty/prebuilds/${npm}`
  const shared = [`@img/sharp-${npm}`, `@koromix/koffi-${npm}/${npm.replace('-', '_')}/koffi.node`]
  // Terminals ask for this console host instead of the one in Windows. Sharp's Windows package contains libvips.
  if (npm.startsWith('win32-')) return [...shared, ...['conpty.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe'].map(name => `${pty}/${name}`)]
  const unix = [...shared, `${pty}/pty.node`, `@img/sharp-libvips-${npm}`]
  const system = `@deepseek-ai/node-addon-system-${npm}/bin`
  return npm.startsWith('darwin-')
    ? [...unix, `${pty}/spawn-helper`, `${system}/system.node`, `${CUA_HELPER_PACKAGE}/native/bin/${npm}/current.json`]
    : [...unix, `${system}/glibc/system.node`, `${system}/landlock-run`]
}

/**
 * Remove files for other platforms, about 60% of the installed modules. The images and the desktop packages use glibc, so
 * musl builds go too. The AppImage build also fails on them: it resolves the libraries of every bundled binary.
 * @param modules - staged `node_modules` directory.
 * @param npm - npm platform name to keep, such as `linux-x64`.
 * @throws when a module the executable needs has no build for the platform.
 */
export function pruneNativeModules(modules: string, npm: string): void {
  const prebuilds = join(modules, 'node-pty/prebuilds')
  for (const name of existsSync(prebuilds) ? readdirSync(prebuilds) : []) {
    if (name !== npm) rmSync(join(prebuilds, name), { recursive: true })
  }
  // Debug symbols, most of the Windows files.
  const kept = join(prebuilds, npm)
  for (const name of existsSync(kept) ? readdirSync(kept) : []) {
    if (name.endsWith('.pdb')) rmSync(join(kept, name))
  }
  // Another copy of the Windows console host, for builds from source.
  rmSync(join(modules, 'node-pty/third_party'), { recursive: true, force: true })
  const images = join(modules, '@img')
  for (const name of existsSync(images) ? readdirSync(images) : []) {
    if (name.includes('linuxmusl')) rmSync(join(images, name), { recursive: true })
  }
  rmSync(join(modules, `@koromix/koffi-${npm}`, npm.replace('linux-', 'musl_')), { recursive: true, force: true })
  rmSync(join(modules, `@deepseek-ai/node-addon-system-${npm}/bin/musl`), { recursive: true, force: true })
  for (const required of requiredFiles(npm)) {
    if (!existsSync(join(modules, required))) throw new Error(`The native modules for ${npm} lack ${required}`)
  }
}

/**
 * Replace the links that `ensurePackageRootIndices` made with small modules that load the same files. Windows creates
 * links only for administrators and in developer mode, and the tar in Git for Windows fails on a link that comes before
 * its target. Copies would not work: the target of `sharp.node` is JavaScript, which the name turns into a native library.
 * @param modules - staged `node_modules` directory.
 * @throws when a target is not CommonJS or JSON, which `require` could not forward.
 */
export function replaceLinks(modules: string): void {
  for (const entry of readdirSync(modules, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue
    const link = join(entry.parentPath, entry.name)
    const target = readlinkSync(link).replaceAll('\\', '/')
    if (!/\.(?:cjs|json)$/u.test(target)) throw new Error(`Windows archives cannot contain the link ${link} -> ${target}`)
    rmSync(link)
    // `require` also tries a name with `.js` added, so `sharp.node` finds `sharp.node.js`.
    writeFileSync(link.endsWith('.js') ? link : `${link}.js`, `module.exports = require(${JSON.stringify(`./${target}`)})\n`)
  }
}

function run(command: string, args: string[], env: Record<string, string> = {}, cwd?: string): void {
  const { status, error } = spawnSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } })
  if (error) throw error
  if (status !== 0) throw new Error(`${command} exited with ${String(status)}`)
}

async function main(): Promise<void> {
  const [triple, output] = process.argv.slice(2)
  const target = triple === undefined ? undefined : TARGETS[triple]
  if (triple === undefined || target === undefined || output === undefined) {
    throw new Error(`usage: bun scripts/package-runtime.ts <${Object.keys(TARGETS).join('|')}> <output directory>`)
  }
  const { compileBinary } = await import('./compile-binary.ts')
  const { copyTargetRipgrep } = await import('./target-ripgrep.ts')
  const root = resolve(import.meta.dirname, '..')
  const destination = resolve(output)
  mkdirSync(destination, { recursive: true })
  const staging = mkdtempSync(join(tmpdir(), 'dsh-runtime-'))
  try {
    const exe = target.npm.startsWith('win32-') ? '.exe' : ''
    compileBinary(join(staging, `dsh${exe}`), target.bun)
    copyTargetRipgrep(root, triple, [join(staging, `rg${exe}`)])
    run(process.execPath, [join(root, 'scripts/package-native-system.ts'), staging], { BUN_TARGET: target.bun, OMIT_OFFICE_ENGINE: '1' })
    pruneNativeModules(join(staging, 'node_modules'), target.npm)
    if (target.npm.startsWith('win32-')) replaceLinks(join(staging, 'node_modules'))

    const name = `dsh-runtime-${triple}.tar.gz`
    // COPYFILE_DISABLE keeps macOS metadata files out of archives built on a Mac. The archive has a relative path
    // because the tar in Git for Windows takes `C:` for the name of a remote host.
    run('tar', ['-czf', name, `dsh${exe}`, `rg${exe}`, 'node_modules'], { COPYFILE_DISABLE: '1' }, staging)
    copyFileSync(join(staging, name), join(destination, name))
    const hash = createHash('sha256').update(readFileSync(join(destination, name))).digest('hex')
    writeFileSync(join(destination, `${name}.sha256`), `${hash}  ${name}\n`)
    console.log(`[+] ${join(destination, name)}`)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

if (import.meta.main) await main()
