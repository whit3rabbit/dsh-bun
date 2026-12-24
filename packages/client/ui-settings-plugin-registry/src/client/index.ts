/**
 * Browser half of the plugin registry page. It registers into the Plugins
 * page's `plugins.item` slot while the Host serves the `plugin-manager`
 * namespace, so a deployment without the plugin manager shows no trace of it.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: the ctx.locale, ctx.configForms, and ctx.slots merges, and the 'plugins.item' slot.
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { en, zh, type PluginRegistryKey } from './locales.ts'
import { PluginRegistryCard } from './PluginRegistryCard.tsx'
import { PLUGIN_MANAGER_NS, PluginRegistryController } from './registry-controller.ts'

export type { PluginRegistryCardProps } from './PluginRegistryCard.tsx'
export type { PluginRegistryFace, PluginRegistrySettings, PluginRegistryState } from './registry-controller.ts'
export type { PluginRegistryKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Plugin registry page copy. */
    'settings.pluginRegistry': PluginRegistryKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'settings.pluginRegistry'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'configForms']

/**
 * Mount the page while the Host serves the plugin manager's namespace.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'ui-settings-plugin-registry: dictionaries')
  const t = ctx.locale.bind(NS)
  const controller = new PluginRegistryController(ctx.configForms.get(PLUGIN_MANAGER_NS))
  ctx.effect(() => () => { controller.dispose() }, 'ui-settings-plugin-registry: form subscription')
  ctx.effect(() => ctx.configForms.whileServed([PLUGIN_MANAGER_NS], () => ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: 'plugin-registry', order: 5, label: () => t('title'), locale: NS, inject: () => controller.inject(),
  }, PluginRegistryCard))), 'ui-settings-plugin-registry: page')
}
