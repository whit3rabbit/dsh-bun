/** Share the executable's module instances with plugins loaded from disk. */
import type { PluginBuilder } from 'bun'

/**
 * Register embedded package exports with Bun before importing profile plugins.
 * Uses the `Bun` global, because this module also loads on Node, where a value import from `bun` fails.
 * @param modules - Lazy imports of the host's embedded modules, keyed by public package specifier.
 */
export function registerBuiltinModules(modules: Readonly<Record<string, () => Record<string, unknown>>>): void {
  Bun.plugin({
    name: 'dsh-embedded-modules',
    setup(builder: PluginBuilder) {
      for (const [specifier, load] of Object.entries(modules)) {
        builder.module(specifier, () => ({ loader: 'object', exports: load() }))
      }
    },
  })
}
