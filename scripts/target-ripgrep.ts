import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * Name the ripgrep package that holds the executable for a Rust target.
 * @param triple - Rust target triple, such as `x86_64-apple-darwin`.
 * @returns the package name, its npm platform, and the executable's path inside it; an unsupported target throws.
 */
export function ripgrepPackage(triple: string): { name: string; os: string; cpu: string; executable: string } {
  const cpu = triple.startsWith('aarch64-') ? 'arm64' : triple.startsWith('x86_64-') ? 'x64' : undefined
  const os = triple.includes('-darwin') ? 'darwin' : triple.includes('-windows-') ? 'win32' : triple.includes('-linux-') ? 'linux' : undefined
  if (!cpu || !os) throw new Error(`No ripgrep executable is known for ${triple}`)
  return { name: `@vscode/ripgrep-${os}-${cpu}`, os, cpu, executable: os === 'win32' ? 'bin/rg.exe' : 'bin/rg' }
}

/**
 * Copy the ripgrep executable for a target. `bun install` adds only the host's package,
 * so a cross-build downloads the same pinned version for its target.
 * @param root - repository root.
 * @param triple - Rust target triple of the build.
 * @param destinations - files to write.
 */
export function copyTargetRipgrep(root: string, triple: string, destinations: string[]): void {
  const { name, os, cpu, executable } = ripgrepPackage(triple)
  const entry = createRequire(join(root, 'packages/util/ripgrep/package.json')).resolve('@vscode/ripgrep')
  const copy = (source: string): void => { for (const destination of destinations) copyFileSync(source, destination) }

  let installed: string | undefined
  try {
    installed = createRequire(entry).resolve(`${name}/${executable}`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error
  }
  if (installed) {
    copy(installed)
    return
  }

  const { optionalDependencies } = JSON.parse(readFileSync(join(dirname(entry), '../package.json'), 'utf8')) as { optionalDependencies?: Record<string, string> }
  const version = optionalDependencies?.[name]
  if (!version) throw new Error(`@vscode/ripgrep does not provide ${name}`)
  const staging = mkdtempSync(join(tmpdir(), 'dsh-ripgrep-'))
  try {
    writeFileSync(join(staging, 'package.json'), JSON.stringify({ private: true, dependencies: { [name]: version } }))
    const result = spawnSync('bun', ['install', '--production', '--ignore-scripts', `--os=${os}`, `--cpu=${cpu}`], { cwd: staging, stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`Installing ${name}@${version} failed: ${result.status}`)
    copy(join(staging, 'node_modules', name, executable))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
