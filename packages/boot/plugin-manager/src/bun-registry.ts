/**
 * Which registry Bun's own configuration names in a directory. Bun has no command that prints it, so this reads the
 * sources Bun 1.5 reads, in its order.
 * @module @deepseek-ai/dsh-plugin-manager/bun-registry
 */

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { OFFICIAL_NPM_REGISTRY, REGISTRY_URL } from './registry.ts'

/** What one source says: a value, `undefined` for nothing, so the next source decides, or null when it cannot be told. */
type Named = string | null | undefined

/** The text of a file, undefined when there is none. */
async function textOf(path: string): Promise<string | undefined> {
  try { return await readFile(path, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** The registry an `.npmrc` names: the last top-level `registry` line. */
async function npmrcRegistry(path: string): Promise<Named> {
  let named: Named
  for (const line of (await textOf(path))?.replace(/^\uFEFF/, '').split(/\r?\n/) ?? []) {
    if (/^\s*\[/.test(line)) break
    const value = /^\s*(["']?)registry\1\s*=(.*)$/.exec(line)?.[2]
    if (value !== undefined) named = value.trim().replace(/^(["'])(.*)\1$/, '$2')
  }
  return named
}

/** The registry a bunfig names, as a URL or a table holding one. */
async function bunfigRegistry(path: string): Promise<Named> {
  const text = await textOf(path)
  if (text === undefined) return undefined
  const toml = (globalThis as { Bun?: { TOML: { parse(text: string): object } } }).Bun?.TOML
  if (toml === undefined) return null
  const { install } = toml.parse(text) as { install?: { registry?: string | { url?: string } } }
  const registry = install?.registry
  if (registry === undefined) return undefined
  return (typeof registry === 'string' ? registry : registry.url) ?? null
}

/** Whether an environment file Bun loads from the directory sets a registry. */
async function environmentFileNamesRegistry(dir: string): Promise<boolean> {
  for (const name of await readdir(dir)) {
    if (/^\.env(?:\.|$)/.test(name) && /^\s*(?:export\s+)?\w+_config_registry\s*=/im.test(await textOf(join(dir, name)) ?? '')) return true
  }
  return false
}

/** The first source that names a registry. */
async function namedRegistry(dir: string, env: Readonly<Record<string, string | undefined>>): Promise<Named> {
  if (await environmentFileNamesRegistry(dir)) return null
  const fromEnvironment = env.BUN_CONFIG_REGISTRY || env.NPM_CONFIG_REGISTRY || env.npm_config_registry
  if (fromEnvironment) return fromEnvironment
  const home = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || undefined
  const xdg = env.XDG_CONFIG_HOME || undefined
  const bunfigHome = xdg ?? home
  const userconfig = env.NPM_CONFIG_USERCONFIG || env.npm_config_userconfig
  // One user file is read: the named one even when it is missing, else the first that exists.
  const userNpmrcs = userconfig ? [userconfig] : [xdg, home].filter(base => base !== undefined).map(base => join(base, '.npmrc'))
  const sources: (() => Promise<Named>)[] = [
    () => bunfigRegistry(join(dir, 'bunfig.toml')),
    ...bunfigHome === undefined ? [] : [() => bunfigRegistry(join(bunfigHome, '.bunfig.toml'))],
    () => npmrcRegistry(join(dir, '.npmrc')),
    async () => {
      for (const path of userNpmrcs) {
        if (await textOf(path) !== undefined) return await npmrcRegistry(path)
      }
      return undefined
    },
  ]
  for (const source of sources) {
    const named = await source()
    if (named !== undefined) return named
  }
  return OFFICIAL_NPM_REGISTRY
}

/**
 * Read the registry Bun asks when a command names none.
 *
 * A registry taken for public may be followed by a public fallback, which would send a private package's name there.
 * So anything this cannot resolve exactly as Bun does, such as a variable, an unreadable file, or a registry set in an
 * environment file, is answered with null and never with the public default.
 * @param dir - the directory Bun runs in.
 * @param env - the environment Bun runs with.
 * @returns the registry URL without credentials, or null when it could not be told.
 */
export async function readBunRegistry(dir: string, env: Readonly<Record<string, string | undefined>>): Promise<string | null> {
  try {
    const named = await namedRegistry(dir, env)
    if (named === null || named === undefined || named.includes('$') || !REGISTRY_URL.test(named)) return null
    const url = new URL(named)
    url.username = ''
    url.password = ''
    return url.href
  } catch (error) {
    // An unreadable or malformed file: Bun's answer is unknown.
    void error
    return null
  }
}
