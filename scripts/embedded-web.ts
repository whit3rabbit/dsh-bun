/**
 * Collect the built web UI that a standalone executable embeds: the `apps/web` page and, for every client package, the
 * files the plugin routes serve. Source maps, type output and Host code stay out.
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, globSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CLIENT_CHUNK_FILE } from '../packages/client/modules/src/chunks.ts'

interface ClientManifest {
  name: string
  exports?: Record<string, string | { default?: string }>
  dsh?: { client?: unknown }
}

/** The one asset export the plugin route can serve from an executable, where package `exports` do not resolve. */
const ASSET_EXPORT = './lib/assets/*'

/**
 * Copy the web UI into `destination`, laid out as the executable reads it.
 * @param root - repository root holding the build output.
 * @param destination - directory to create.
 * @throws when the page or a client package has not been built, or a package exports its assets from another directory.
 */
export function stageEmbeddedWeb(root: string, destination: string): void {
  const page = join(root, 'apps/web/dist')
  if (!existsSync(join(page, 'index.html'))) throw new Error('apps/web/dist/index.html is missing; run `bun run build:web` first')
  cpSync(page, destination, { recursive: true, filter: path => !path.endsWith('.map') })

  const plugins = join(destination, 'client-plugins')
  for (const file of globSync('packages/*/*/package.json', { cwd: root })) {
    const manifest = JSON.parse(readFileSync(join(root, file), 'utf8')) as ClientManifest
    if (manifest.dsh?.client === undefined) continue
    const source = join(root, dirname(file))
    const target = join(plugins, manifest.name)
    const client = manifest.exports?.['./client']
    const entry = typeof client === 'string' ? client : client?.default
    if (entry === undefined || !existsSync(join(source, entry))) {
      throw new Error(`${manifest.name} has no built client bundle; run \`bun run build:client\` first`)
    }
    mkdirSync(join(target, 'lib'), { recursive: true })
    cpSync(join(source, 'package.json'), join(target, 'package.json'))
    cpSync(join(source, entry), join(target, entry))
    for (const name of readdirSync(join(source, 'lib'))) {
      if (CLIENT_CHUNK_FILE.test(name) && !name.startsWith('client.node.')) cpSync(join(source, 'lib', name), join(target, 'lib', name))
    }
    const assets = manifest.exports?.['./assets/*']
    if (assets === undefined) continue
    if (assets !== ASSET_EXPORT) throw new Error(`${manifest.name} must export "./assets/*" as "${ASSET_EXPORT}" to be embedded`)
    cpSync(join(source, 'lib/assets'), join(target, 'lib/assets'), { recursive: true })
  }

  // Embedded files have no timestamps, so this hash is what gives changed bundles new URLs.
  const hash = createHash('sha256')
  for (const file of globSync('**/*', { cwd: plugins, withFileTypes: true }).filter(file => file.isFile()).map(file => join(file.parentPath, file.name)).sort()) {
    const bytes = readFileSync(file)
    hash.update(`${file.slice(plugins.length)}\0${String(bytes.length)}\0`).update(bytes)
  }
  writeFileSync(join(plugins, 'build-id'), hash.digest('hex'))
}
