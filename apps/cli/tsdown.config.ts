import { defineConfig } from 'tsdown'

/**
 * Empty registry for the published CLI. The generated one embeds plugins in the Bun executable and requires their
 * workspace sources, while an npm installation loads the packages beside it.
 */
const withoutEmbeddedPlugins = {
  name: 'cli-without-embedded-plugins',
  resolveId: (source: string): string | undefined => source === './builtin-plugins.generated.js' ? '\0builtin-plugins' : undefined,
  load: (id: string): string | undefined => id === '\0builtin-plugins'
    ? 'export const BUILTIN_PLUGINS = {}\nexport const BUILTIN_MODULES = {}\n'
    : undefined,
}

/**
 * The dsh CLI ships its command and the profile lifecycle shared with Desktop.
 * Declarations come from `tsc -b` (dts: false), matching every package.
 */
export default defineConfig({
  entry: { bin: 'lib/types/installed-bin.js', 'profile-boot': 'lib/types/profile-boot.js' },
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: ['lib/*.js'],
  plugins: [withoutEmbeddedPlugins],
})
