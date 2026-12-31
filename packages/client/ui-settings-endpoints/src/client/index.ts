/**
 * Browser half of the vendor-neutral Models page. It takes the same
 * `settings.section` id as `ui-settings-models`, so a composition mounts one of
 * the two.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: the ctx.configForms merge and the 'settings.section' slot.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the ctx.remote merge and the forwarded Host events.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { EndpointsController } from './endpoints-controller.ts'
import { EndpointsSection, type EndpointsFace } from './EndpointsSection.tsx'
import { en, zh, type EndpointsKey } from './locales.ts'
import { SetupStep, type SetupStepFace } from './SetupStep.tsx'

export type { EndpointsFace, EndpointsSectionProps } from './EndpointsSection.tsx'
export type { EndpointsKey } from './locales.ts'
export type { SetupStepFace } from './SetupStep.tsx'

/** Names the Settings page that the first-run prompt opens in place of the endpoint form. */
export interface ModelSetupPage {
  /** Id of a registered `settings.section` entry on which the user can add a model. */
  readonly section: string
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Optional; provided by a plugin with its own page for adding a model. A second provider fails to load. */
    modelSetupPage?: ModelSetupPage
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Copy of the vendor-neutral Models page. */
    'settings.endpoints': EndpointsKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'settings.endpoints'

/** Required services (cordis fiber inject). */
export const inject = [
  'slots', 'locale', 'remote', 'remote:credentials', 'remote:llm', 'remote:settings', 'remote:models', 'configForms',
]

/**
 * Register the Models page and keep an opened page current with pushed changes.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'ui-settings-endpoints: dictionaries')
  const t = ctx.locale.bind(NS)
  const controller = new EndpointsController(ctx, ctx.configForms.describe())
  const actions = controller.actions()
  ctx.effect(() => {
    const refresh = (): void => { controller.refresh() }
    const disposers = [
      ctx.remote.$on('settings/document-updated', refresh),
      ctx.remote.$on('credentials/record-updated', refresh),
      ctx.remote.$on('credentials/reference-updated', refresh),
      ctx.remote.$on('llm/adapters-updated', refresh),
      ctx.on('connection/reset', refresh),
    ]
    return () => { for (const dispose of disposers) dispose() }
  }, 'ui-settings-endpoints: pushed changes')
  const face = (): EndpointsFace => ({ actions, hooks: { endpoints: controller.store } })
  const setupSection = (): string | undefined => {
    const section = ctx.get('modelSetupPage')?.section
    if (section === undefined || ctx.slots.entries('settings.section').some(entry => entry.options.id === section)) return section
    ctx.logger.warn(`modelSetupPage names the Settings page "${section}", which is not registered; opening Models instead`)
    return undefined
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'models', order: 10, label: () => t('nav'), locale: NS,
    inject: face,
  }, EndpointsSection))
  ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
    name: 'settings.onboarding', id: 'model-endpoint', order: 0, locale: NS,
    inject: (): SetupStepFace => ({ ...face(), setupSection }),
  }, SetupStep))
}
