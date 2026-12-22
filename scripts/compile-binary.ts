/**
 * Compile the CLI into a standalone executable. The CLI build and the desktop sidecar build share these flags.
 *
 * Usage: `bun scripts/compile-binary.ts <outfile>`
 */
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

/**
 * Flags for every shipped executable.
 *
 * - No autoload: a compiled executable otherwise reads `bunfig.toml` and `.env*` from the directory it starts in, and
 *   a `preload` there runs before the harness does. Users start dsh inside repositories they have not reviewed.
 * - Bytecode: skips parsing at startup. It needs ESM output because the entrypoint uses top-level await.
 *
 * Never add `--minify`: the Typert gateway reads parameter names from function source.
 * Never add `--trim` or `--aot`: both drop the Bun command line that plugin installs run through `BUN_BE_BUN=1`.
 */
const COMPILE_FLAGS = ['--bytecode', '--format=esm', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig']

/**
 * Compile `apps/cli/src/bin.ts`.
 * @param outfile - executable path, relative to the repository root or absolute.
 * @param target - Bun cross-compilation target such as `bun-darwin-x64`; the host platform when omitted.
 * @throws when `bun build` fails.
 */
export function compileBinary(outfile: string, target?: string): void {
  const args = ['build', 'apps/cli/src/bin.ts', '--compile', ...COMPILE_FLAGS, '--outfile', outfile]
  if (target) args.push(`--target=${target}`)
  const { status, error } = spawnSync(process.execPath, args, { cwd: resolve(import.meta.dir, '..'), stdio: 'inherit' })
  if (error) throw error
  if (status !== 0) throw new Error(`bun build --compile exited with ${String(status)}`)
}

if (import.meta.main) {
  const outfile = process.argv[2]
  if (!outfile) throw new Error('usage: bun scripts/compile-binary.ts <outfile>')
  compileBinary(outfile)
}
