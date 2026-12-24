/** Packages the privacy branch leaves out of compiled distributions; each stays installable on demand. */
import { CONNECTOR_BUNDLES, ON_DEMAND_BUNDLES } from '../packages/util/official-bundles/src/bundles.ts'

const EXCLUDED_PACKAGES = new Set<string>([...ON_DEMAND_BUNDLES, ...CONNECTOR_BUNDLES])
/** Name prefixes under `packages/experimental/`. */
const EXCLUDED_EXPERIMENTAL_NAMES = [
  'im-',
  'translator',
  'speech-to-text-',
  'text-to-speech-',
  'exec-host-ssh',
  'forge-',
  'liveshare',
  'client-ui-connectors',
  'client-ui-exec-host',
  'client-ui-im-connector',
  'client-ui-cot-translation',
  'client-ui-voice-input',
  'client-ui-read-aloud',
  'client-ui-forge',
  'client-ui-liveshare',
  'plugin-market-bundle',
  'cot-translation-bundle',
  'voice-input-bundle',
  'read-aloud-bundle',
]

function isExcludedPath(relDir: string): boolean {
  const normalized = relDir.replaceAll('\\', '/')
  if (normalized.startsWith('vendor/im/')) return true
  if (normalized.startsWith('packages/connector/') && normalized !== 'packages/connector/cli-account') return true
  if (normalized.startsWith('packages/experimental/')) {
    const pkgDir = normalized.slice('packages/experimental/'.length)
    return pkgDir === 'im' || pkgDir === 'forge' || EXCLUDED_EXPERIMENTAL_NAMES.some(prefix => pkgDir.startsWith(prefix))
  }
  return false
}

/**
 * Decide whether a workspace package is left out of packaged assets.
 * @param name - the package name.
 * @param relDir - its directory relative to the repository root, with either path separator.
 * @returns true for on-demand and connector bundles, and packages that call external services.
 */
export function isExcludedPackage(name: string, relDir: string): boolean {
  return EXCLUDED_PACKAGES.has(name) || isExcludedPath(relDir)
}
