/**
 * The macOS Computer Use helper for compiled executables. It is the application DeepSeek signed, notarized and published
 * to npm for the same version: macOS ties the Accessibility and Screen Recording permissions to its signature, and a
 * locally signed one would lose them whenever its code changes.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CUA_ARCHITECTURES, CUA_MANIFEST, readCuaApplication, verifyCuaHelperPayload } from './cua-helper/payload.ts'

/** Package that carries the helper; compiled executables look for it in `node_modules` beside themselves. */
export const CUA_HELPER_PACKAGE = '@deepseek-ai/dsh-cua-macos'
/** Apple Developer team of the published helper. A new team is a new signer: check who it is before changing this. */
const TEAM_ID = 'NAN929V4UM'

/**
 * Check a helper directory: the application matches its receipt and, on a Mac, has the expected signature.
 * @param directory - `native/bin/darwin-<arch>` of the package.
 * @throws when a file changed, or the application is not signed by the expected team and notarized.
 */
export function verifyMacosCuaHelper(directory: string): void {
  const { application } = readCuaApplication(directory)
  // Only macOS has codesign. Other hosts can package for macOS too, and npm's integrity hash covers the download there.
  if (process.platform !== 'darwin') return
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--deep',
    '-R', `=anchor apple generic and certificate leaf[subject.OU] = "${TEAM_ID}" and notarized`, application], { stdio: 'inherit' })
}

/**
 * Check an unpacked npm package before any of it is copied.
 * @param root - package directory.
 * @param version - version this checkout expects; the helper and the Host share a private protocol.
 * @throws when the package is another version, names another signer, or has incomplete or changed applications.
 */
export function verifyPublishedCuaHelper(root: string, version: string): void {
  const { sourceDigest } = JSON.parse(readFileSync(join(root, CUA_MANIFEST), 'utf8')) as { sourceDigest: string }
  // The digest covers upstream's build scripts, which this fork changes, so it cannot be compared with this checkout.
  const manifest = verifyCuaHelperPayload(root, { sourceDigest, architectures: CUA_ARCHITECTURES })
  if (manifest.version !== version) throw new Error(`${CUA_HELPER_PACKAGE} contains the helper ${manifest.version}, expected ${version}`)
  if (manifest.teamId !== TEAM_ID) throw new Error(`${CUA_HELPER_PACKAGE} was signed by team ${manifest.teamId}, expected ${TEAM_ID}`)
}

/**
 * Install the published helper into a staged `node_modules`.
 * @param modules - staged `node_modules` directory.
 * @param arch - npm CPU name of the target Mac.
 * @throws when the workspace version is not on npm or its helper fails a check.
 */
export function stageMacosCuaHelper(modules: string, arch: string): void {
  const { name, version, license } = JSON.parse(readFileSync(new URL('../packages/computer-use/cua-macos/package.json', import.meta.url), 'utf8')) as Record<'name' | 'version' | 'license', string>
  const staging = mkdtempSync(join(tmpdir(), 'dsh-cua-helper-'))
  try {
    // A separate directory: the package's dependencies are already inside the executable.
    writeFileSync(join(staging, 'package.json'), JSON.stringify({ private: true, dependencies: { [name]: version } }))
    const installed = spawnSync('bun', ['install', '--production', '--ignore-scripts', '--omit=peer'], { cwd: staging, stdio: 'inherit' })
    if (installed.error) throw installed.error
    if (installed.status !== 0) throw new Error(`Installing ${name}@${version} failed: ${String(installed.status)}`)
    const source = join(staging, 'node_modules', name)
    verifyPublishedCuaHelper(source, version)
    const target = `native/bin/darwin-${arch}`
    verifyMacosCuaHelper(join(source, target))
    const destination = join(modules, name)
    mkdirSync(destination, { recursive: true })
    // No entry points: the executable runs its own copy of the plugin and only needs this directory's location.
    writeFileSync(join(destination, 'package.json'), `${JSON.stringify({ name, version, license }, null, 2)}\n`)
    cpSync(join(source, target), join(destination, target), { recursive: true })
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
