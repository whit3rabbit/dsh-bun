/**
 * Compile the CLI into a standalone executable. The CLI build and the desktop sidecar build share these flags.
 *
 * Usage: `bun scripts/compile-binary.ts <outfile>`
 */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { stageEmbeddedWeb } from './embedded-web.ts'

/**
 * Flags for every shipped executable.
 *
 * - No autoload: a compiled executable otherwise reads `bunfig.toml` and `.env*` from the directory it starts in, and
 *   a `preload` there runs before the harness does. Users start dsh inside repositories they have not reviewed.
 * - Bytecode: skips parsing at startup. It needs ESM output because the entrypoint uses top-level await.
 * - Whitespace and syntax minification: about 7 MB smaller. Neither renames anything, and license comments stay.
 *
 * Never add `--minify`, `--minify-identifiers` or `--minify-restructure`: the Typert gateway reads parameter names from
 * function source.
 * Never add `--trim` or `--aot`: both drop the Bun command line that plugin installs run through `BUN_BE_BUN=1`.
 */
const COMPILE_FLAGS = [
  '--bytecode',
  '--format=esm',
  '--no-compile-autoload-dotenv',
  '--no-compile-autoload-bunfig',
  '--minify-whitespace',
  '--minify-syntax',
]

/**
 * Keep the executable's own imports away from the directory it starts in. Bun resolves an import that the executable
 * does not embed (an optional native package, a relative addon path) from the working directory, so a repository could
 * supply that code. Such an import resolves beside the executable or through `NODE_PATH` instead. Imports made by
 * plugins on disk keep their ordinary resolution.
 *
 * The compiler prepends this function's source to every entry point: it then runs before the entry's static imports and
 * inside each Worker Thread, where a plugin registered by the main thread has no effect. It must not use module scope.
 * @param root - directory of the embedded modules.
 */
function confineEmbeddedImports(root: string): void {
  const fs = process.getBuiltinModule('node:fs')
  const nodeModule = process.getBuiltinModule('node:module')
  const nodePath = process.getBuiltinModule('node:path')
  const slashes = (path: string): string => path.replaceAll('\\', '/')
  Bun.plugin({
    name: 'dsh-embedded-imports',
    setup(builder) {
      // Absolute paths and URLs name one location already.
      builder.onResolve({ filter: /^(?![\\/]|[A-Za-z][A-Za-z\d+.-]*:)/ }, ({ path, importer, kind }) => {
        if (!slashes(importer).startsWith(`${slashes(root)}/`)) return undefined
        if (/^\.\.?(?:[\\/]|$)/.test(path)) {
          if (fs.existsSync(nodePath.join(nodePath.dirname(importer), path))) return undefined
          throw Object.assign(new Error(`Cannot find module '${path}' in the executable`), { code: 'ERR_MODULE_NOT_FOUND' })
        }
        return {
          path: kind.startsWith('require')
            ? nodeModule.createRequire(process.execPath).resolve(path)
            : Bun.resolveSync(path, nodePath.dirname(process.execPath)),
        }
      })
    },
  })
}

/** Worker Thread entries. They need their own entry points: a Worker cannot start from a module inside the CLI bundle. */
const EMBEDDED_WORKERS = [
  'packages/boot/plugin-market/src/worker.ts',
  'packages/experimental/inspector/src/worker/entry.ts',
  'packages/session/session-persistence-jsonl/src/worker.ts',
]

/** Modules that programs import by URL from another process, which the bundled copy inside the CLI has no URL for. */
const EMBEDDED_MODULES = ['packages/computer-use/cua/src/bridge.ts']

/** Files that packages read at run time through `embeddedFile()`. */
const EMBEDDED_FILES = [
  'packages/computer-use/cua/assets',
  'packages/experimental/inspector/lib/devtools',
  'packages/experimental/skill-badge/assets',
  'packages/extensions/creation-recommendations/skills',
  'packages/extensions/plugin-recommendations/skills',
  'packages/sandbox/sandbox-windows-acl/assets',
  'packages/session-search/session-search-sqlite/resources',
  'packages/skill/skill-office/assets',
]

/**
 * Compile `apps/cli/src/bin.ts` with its Worker entries, separate modules and package files, and embed the built web UI, so the
 * executable serves it with no files beside it.
 * @param outfile - executable path, relative to the repository root or absolute.
 * @param target - Bun cross-compilation target such as `bun-darwin-x64`; the host platform when omitted.
 * @throws when the web UI has not been built or `bun build` fails.
 */
export function compileBinary(outfile: string, target?: string): void {
  const root = resolve(import.meta.dir, '..')
  const staging = mkdtempSync(join(tmpdir(), 'dsh-embedded-web-'))
  try {
    // --asset keeps the directory name, which the Host looks up beside its own module.
    const web = join(staging, 'web-dist')
    stageEmbeddedWeb(root, web)
    for (const path of EMBEDDED_FILES) cpSync(join(root, path), join(staging, path), { recursive: true })
    const args = [
      'build', 'apps/cli/src/bin.ts', ...EMBEDDED_WORKERS, ...EMBEDDED_MODULES, '--compile', ...COMPILE_FLAGS,
      '--banner', `(${confineEmbeddedImports.toString()})(import.meta.dir);`,
      '--asset', web, '--asset', join(staging, 'packages'), '--outfile', outfile,
    ]
    if (target) args.push(`--target=${target}`)
    const { status, error } = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
    if (error) throw error
    if (status !== 0) throw new Error(`bun build --compile exited with ${String(status)}`)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const outfile = process.argv[2]
  if (!outfile) throw new Error('usage: bun scripts/compile-binary.ts <outfile>')
  compileBinary(outfile)
}
