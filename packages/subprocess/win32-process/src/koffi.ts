/** Process-realm lazy access to Koffi's CommonJS entry. */

import type koffi from 'koffi'
import { createLazyRequire } from '@deepseek-ai/dsh-lazy-require'

/** Koffi runtime export type. */
export type Koffi = typeof koffi

const requireInstalled = createLazyRequire<Koffi>('koffi', import.meta.url)

/**
 * Load Koffi on the first Win32 native operation. The literal `require` embeds Koffi's native file in the Windows
 * executable; Bun drops the branch from builds for other platforms, where sandboxed commands can write to the temporary
 * directory that Bun unpacks native files into.
 * @returns the Koffi module.
 * @throws when Koffi is not installed.
 */
export function requireKoffi(): Koffi {
  if (process.platform === 'win32' && (globalThis as { Bun?: { isStandaloneExecutable?: boolean } }).Bun?.isStandaloneExecutable === true) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- an import() would make this lazy loader asynchronous
    return require('koffi') as Koffi
  }
  return requireInstalled()
}

/** Return whether Koffi is loadable in the current runtime environment. */
export function isKoffiAvailable(): boolean {
  try {
    requireKoffi()
    return true
  } catch {
    return false
  }
}
