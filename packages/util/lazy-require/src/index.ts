/** Caller-relative lazy loading for CommonJS-compatible Host dependencies. */

import { createRequire } from 'node:module'
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Create a successful-result cache around Node's caller-relative `require`.
 * A failed load is not cached, so a corrected installation can be retried.
 * @param specifier - Literal dependency specifier declared by the caller package.
 * @param parentURL - Caller's `import.meta.url`, which owns package resolution.
 * @returns a zero-argument loader that resolves the dependency on first use.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- preserves caller-supplied module types
export function createLazyRequire<T>(specifier: string, parentURL: string | URL): () => T {
  const compiled = process.versions.bun && !basename(process.execPath).toLowerCase().startsWith('bun')
  const require = createRequire(compiled ? process.execPath : parentURL)
  let loaded = false
  let value: T
  return () => {
    if (!loaded) {
      value = require(specifier) as T
      loaded = true
    }
    return value
  }
}

/**
 * Locate a package file inside a standalone Bun executable. All packages share one module URL there, so a path relative
 * to `import.meta.url` finds nothing. `scripts/compile-binary.ts` lists the embedded files.
 * @param path - file or directory path from the repository root.
 * @returns the embedded location, or `undefined` when packages are ordinary files on disk.
 */
export function embeddedFile(path: string): URL | undefined {
  const { Bun: bun } = globalThis as { Bun?: { isStandaloneExecutable?: boolean; main: string } }
  return bun?.isStandaloneExecutable === true ? new URL(path, pathToFileURL(bun.main)) : undefined
}
