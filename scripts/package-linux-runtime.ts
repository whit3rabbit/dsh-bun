/**
 * Package the files the Docker images need for one Linux target: the CLI executable, ripgrep and the native modules
 * that a compiled executable loads from `node_modules` beside itself. Terminals, image attachments and the Landlock
 * sandbox fail without those modules, and the sandbox then refuses every shell command.
 *
 * Usage: `bun scripts/package-linux-runtime.ts <triple> <output directory>`, after `build:client` and `build:web`.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/** Supported Rust target triples, with their Bun compile target and npm platform name. */
const TARGETS: Readonly<Record<string, { bun: string; npm: string }>> = {
  'x86_64-unknown-linux-gnu': { bun: 'bun-linux-x64', npm: 'linux-x64' },
  'aarch64-unknown-linux-gnu': { bun: 'bun-linux-arm64', npm: 'linux-arm64' },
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
  // Windows console host sources and binaries.
  rmSync(join(modules, 'node-pty/third_party'), { recursive: true, force: true })
  const images = join(modules, '@img')
  for (const name of existsSync(images) ? readdirSync(images) : []) {
    if (name.includes('linuxmusl')) rmSync(join(images, name), { recursive: true })
  }
  rmSync(join(modules, `@koromix/koffi-${npm}`, npm.replace('linux-', 'musl_')), { recursive: true, force: true })
  rmSync(join(modules, `@deepseek-ai/node-addon-system-${npm}/bin/musl`), { recursive: true, force: true })
  for (const required of [
    `node-pty/prebuilds/${npm}/pty.node`,
    `@img/sharp-${npm}`,
    `@img/sharp-libvips-${npm}`,
    `@koromix/koffi-${npm}/${npm.replace('-', '_')}/koffi.node`,
    `@deepseek-ai/node-addon-system-${npm}/bin/glibc/system.node`,
    `@deepseek-ai/node-addon-system-${npm}/bin/landlock-run`,
    `@deepseek-ai/libreoffice-kit-${npm}-glibc/bin/dsoffice`,
  ]) {
    if (!existsSync(join(modules, required))) throw new Error(`The native modules for ${npm} lack ${required}`)
  }
}

function run(command: string, args: string[], env: Record<string, string> = {}): void {
  const { status, error } = spawnSync(command, args, { stdio: 'inherit', env: { ...process.env, ...env } })
  if (error) throw error
  if (status !== 0) throw new Error(`${command} exited with ${String(status)}`)
}

async function main(): Promise<void> {
  const [triple, output] = process.argv.slice(2)
  const target = triple === undefined ? undefined : TARGETS[triple]
  if (triple === undefined || target === undefined || output === undefined) {
    throw new Error(`usage: bun scripts/package-linux-runtime.ts <${Object.keys(TARGETS).join('|')}> <output directory>`)
  }
  const { compileBinary } = await import('./compile-binary.ts')
  const { copyTargetRipgrep } = await import('./target-ripgrep.ts')
  const root = resolve(import.meta.dirname, '..')
  const destination = resolve(output)
  mkdirSync(destination, { recursive: true })
  const staging = mkdtempSync(join(tmpdir(), 'dsh-linux-runtime-'))
  try {
    compileBinary(join(staging, 'dsh'), target.bun)
    copyTargetRipgrep(root, triple, [join(staging, 'rg')])
    run(process.execPath, [join(root, 'scripts/package-native-system.ts'), staging], { BUN_TARGET: target.bun })
    pruneNativeModules(join(staging, 'node_modules'), target.npm)
    // The office engine is larger than the rest of the slim image. Without it, office previews report that they are unavailable.
    for (const name of ['libreoffice-kit', `libreoffice-kit-${target.npm}-glibc`]) {
      rmSync(join(staging, 'node_modules/@deepseek-ai', name), { recursive: true })
    }

    const name = `dsh-runtime-${triple}.tar.gz`
    // COPYFILE_DISABLE keeps macOS metadata files out of archives built on a Mac.
    run('tar', ['-czf', join(destination, name), '-C', staging, 'dsh', 'rg', 'node_modules'], { COPYFILE_DISABLE: '1' })
    const hash = createHash('sha256').update(readFileSync(join(destination, name))).digest('hex')
    writeFileSync(join(destination, `${name}.sha256`), `${hash}  ${name}\n`)
    console.log(`[+] ${join(destination, name)}`)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

if (import.meta.main) await main()
