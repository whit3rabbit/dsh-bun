import { dirname, resolve } from 'node:path'
import { defineConfig } from 'tsdown'

/**
 * `src/builtin-bundles.ts` embeds files of other packages through relative imports. The compiler emits it one
 * directory deeper without rewriting them, so they resolve from the source file instead.
 */
const embeddedBundleFiles = {
  name: 'app-boot-embedded-bundle-files',
  resolveId(source: string, importer: string | undefined): string | undefined {
    if (importer === undefined || !source.startsWith('../../../../packages/bundle/')) return undefined
    return resolve(dirname(importer).replace(/([\\/])lib[\\/]types$/u, '$1src'), source)
  },
}

/**
 * Embed Include while keeping Loader external so the built include tree and
 * app host bind to one Loader peer.
 */
export default defineConfig([
  {
    entry: ['lib/types/index.js'],
    plugins: [embeddedBundleFiles],
    loader: { '.yml': 'text' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    deps: {
      alwaysBundle: ['@deepseek-ai/cordis-plugin-include'],
    },
  },
  {
    entry: { 'worker/profile-resolution-bootstrap': 'lib/types/profile-resolution/worker-bootstrap.js' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    deps: {
      alwaysBundle: ['resolve.exports'],
    },
  },
])
