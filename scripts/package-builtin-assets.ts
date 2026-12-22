import { cpSync, globSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { ensurePackageRootIndices } from '../packages/boot/app-boot/src/package-indices.ts'
import { CONNECTOR_BUNDLES, ON_DEMAND_BUNDLES } from '../packages/util/official-bundles/src/bundles.ts'

const EXCLUDED_PACKAGES = new Set([...ON_DEMAND_BUNDLES, ...CONNECTOR_BUNDLES])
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
    return EXCLUDED_EXPERIMENTAL_NAMES.some(prefix => pkgDir === prefix || pkgDir.startsWith(prefix))
  }
  return false
}

const root = resolve(import.meta.dir, '..')
for (const file of globSync(['packages/*/*/package.json', 'vendor/*/package.json', 'native/system/packages/entry/package.json'], { cwd: root })) {
  const manifest = JSON.parse(readFileSync(join(root, file), 'utf8'))
  if (!manifest.name.startsWith('@deepseek-ai/')) continue
  const relDir = dirname(file)
  if (EXCLUDED_PACKAGES.has(manifest.name) || isExcludedPath(relDir)) continue
  const source = join(root, relDir)
  for (const output of process.argv.slice(2)) {
    const destination = resolve(output, 'node_modules', manifest.name)
    mkdirSync(destination, { recursive: true })
    cpSync(source, destination, {
      recursive: true,
      verbatimSymlinks: true,
      filter: path => !relative(source, path).split('/').some(part => ['node_modules', 'tests', 'test', '.git'].includes(part)) && !path.endsWith('.tsbuildinfo'),
    })
  }
}
for (const output of process.argv.slice(2)) ensurePackageRootIndices(resolve(output, 'node_modules'))
