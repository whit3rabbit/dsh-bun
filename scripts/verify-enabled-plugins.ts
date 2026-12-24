/**
 * Fail when a shipped profile enables a plugin row, or an enabled plugin names a DeepSeek or China-hosted service,
 * that the baseline does not list.
 *
 * The privacy layers are a denylist, so a plugin added by an upstream sync is on by default. This check makes each
 * one wait for a review: disable it in a `cordis.privacy.patch.yml`, or accept it with `--update`.
 * `verify-no-callouts.ts` sees only the requests a short run makes; this check needs no build and no run.
 *
 * It reads the source of each enabled plugin's own package, not of the packages that one imports.
 *
 * Usage: `bun scripts/verify-enabled-plugins.ts [--update]`.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { composeEntries } from '../packages/boot/app-boot/src/profile.ts'
import { PROFILE_TEMPLATES } from '../packages/util/official-bundles/src/bundles.ts'

const root = resolve(import.meta.dirname, '..')
const BASELINE = join(root, 'scripts/enabled-plugins.baseline.json')

/** Hosts, provider routes, and credentials of DeepSeek services, and hosts of China-based ones. */
const VENDOR = new RegExp([
  String.raw`deepseek\.com`, 'deepseeksvc', 'deepseek-(?:account|official|search-api|fetch-api|asr|tts)', 'DEEPSEEK_[A-Z]',
  'npmmirror', 'hf-mirror', 'gitee', 'feishu', 'larksuite', 'dingtalk', String.raw`qq\.com`, 'aliyun', 'volces',
  'bigmodel', 'moonshot', 'minimax', String.raw`https?://[\w.-]+\.cn\b`,
].join('|'))

/** Reviewed state of the shipped profiles. */
export interface EnabledPlugins {
  /** Profiles that enable each row, keyed by `<row id> <plugin>`. A row disabled only by an expression counts as enabled. */
  readonly rows: Readonly<Record<string, readonly string[]>>
  /** Enabled rows whose config, and source files of enabled plugins whose code, match {@link VENDOR}. */
  readonly vendorReferences: readonly string[]
}

interface Row { readonly id?: string; readonly name?: string; readonly disabled?: unknown; readonly config?: unknown }

/**
 * List the rows a composition can start, including those inside groups and agent presets.
 * @param rows - composed entries.
 * @returns the rows not disabled themselves or through a parent.
 */
export function enabledRows(rows: readonly Row[]): Row[] {
  return rows.filter(row => row.disabled !== true).flatMap((row) => {
    const config = row.config as { plugins?: unknown } | readonly Row[] | undefined
    const nested = Array.isArray(config) ? config as readonly Row[] : (config as { plugins?: unknown } | undefined)?.plugins
    return [row, ...Array.isArray(nested) ? enabledRows((nested as readonly Row[]).filter(item => typeof item === 'object')) : []]
  })
}

/**
 * Whether source text names a vendor service outside whole-line comments.
 * @param source - file text.
 * @returns true when a code line matches.
 */
export function namesVendor(source: string): boolean {
  return source.split('\n').some(line => VENDOR.test(line) && !/^\s*(?:\*|\/\/|\/\*)/u.test(line))
}

/**
 * Describe what the baseline does not list, and what it lists needlessly.
 * @param baseline - reviewed state.
 * @param current - state of this checkout.
 * @returns one line per difference.
 */
export function differences(baseline: EnabledPlugins, current: EnabledPlugins): string[] {
  const pairs = (state: EnabledPlugins): string[] => [
    ...Object.entries(state.rows).flatMap(([row, profiles]) => profiles.map(profile => `row ${row} (${profile})`)),
    ...state.vendorReferences.map(reference => `vendor reference ${reference}`),
  ]
  const [before, after] = [new Set(pairs(baseline)), new Set(pairs(current))]
  return [...[...after].filter(item => !before.has(item)).map(item => `new ${item}`),
    ...[...before].filter(item => !after.has(item)).map(item => `gone ${item}`)]
}

/** Directories of the workspace packages by name. */
function packageDirectories(): Map<string, string> {
  const { workspaces } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { workspaces: string[] | { packages: string[] } }
  const directories = new Map<string, string>()
  for (const pattern of Array.isArray(workspaces) ? workspaces : workspaces.packages) {
    if (pattern.startsWith('!')) continue
    for (const file of new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root })) {
      const { name } = JSON.parse(readFileSync(join(root, file), 'utf8')) as { name?: string }
      if (name !== undefined) directories.set(name, dirname(file).replaceAll('\\', '/'))
    }
  }
  return directories
}

/** Read the state of this checkout. */
function current(): EnabledPlugins {
  const directories = packageDirectories()
  const rows: Record<string, string[]> = {}
  const references = new Set<string>()
  const scanned = new Set<string>()
  for (const [profile, { bundles }] of Object.entries(PROFILE_TEMPLATES)) {
    const layers = bundles.flatMap((bundle) => {
      const directory = directories.get(bundle)
      if (directory === undefined) throw new Error(`${profile}: ${bundle} is not a workspace package`)
      const manifest = JSON.parse(readFileSync(join(root, directory, 'package.json'), 'utf8')) as { dsh: { bundle: { patch: string | string[] } } }
      return [manifest.dsh.bundle.patch].flat()
        .map(file => parseEntryYaml(readFileSync(join(root, directory, file), 'utf8')) as PatchOptions[])
    })
    // A skipped patch means a privacy override names a row that no longer exists.
    const entries = composeEntries(layers, (message) => { throw new Error(`${profile}: ${message}`) })
    for (const { id = '', name = '', config } of enabledRows(entries)) {
      const profiles = rows[`${id} ${name}`] ??= []
      if (!profiles.includes(profile)) profiles.push(profile)
      // A preset's or group's rows are visited on their own.
      if (!Array.isArray(config) && namesVendor(JSON.stringify({ ...config as object, plugins: undefined }))) references.add(`row ${id}`)
      const directory = directories.get(name.split('/').slice(0, 2).join('/'))
      if (directory === undefined || scanned.has(directory) || !existsSync(join(root, directory, 'src'))) continue
      scanned.add(directory)
      for (const file of new Bun.Glob('src/**/*.{ts,tsx,js,mjs}').scanSync({ cwd: join(root, directory) })) {
        const path = `${directory}/${file.replaceAll('\\', '/')}`
        if (namesVendor(readFileSync(join(root, path), 'utf8'))) references.add(path)
      }
    }
  }
  return {
    rows: Object.fromEntries(Object.entries(rows).sort(([a], [b]) => a < b ? -1 : 1).map(([row, profiles]) => [row, profiles.sort()])),
    vendorReferences: [...references].sort(),
  }
}

if (import.meta.main) {
  const state = current()
  if (process.argv.includes('--update')) {
    // One row per line keeps the review diff readable.
    const rows = Object.entries(state.rows).map(([row, profiles]) => `    ${JSON.stringify(row)}: ${JSON.stringify(profiles)}`)
    const references = state.vendorReferences.map(reference => `    ${JSON.stringify(reference)}`)
    writeFileSync(BASELINE, `{\n  "rows": {\n${rows.join(',\n')}\n  },\n  "vendorReferences": [\n${references.join(',\n')}\n  ]\n}\n`)
    console.log(`[+] wrote ${String(rows.length)} rows and ${String(references.length)} vendor references`)
  } else {
    const found = differences(JSON.parse(readFileSync(BASELINE, 'utf8')) as EnabledPlugins, state)
    if (found.length > 0) {
      console.error(`[-] The enabled plugins changed:\n    ${found.join('\n    ')}\n`
        + 'Check what each new entry contacts. Disable it in a cordis.privacy.patch.yml, or accept it with '
        + '`bun run test:enabled-plugins --update` and commit the baseline.')
      process.exit(1)
    }
    console.log(`[+] ${String(Object.keys(state.rows).length)} enabled rows match the baseline`)
  }
}
