/** The plugin registry page: the npm registry plugins are installed from. */

import { useCallback, type ReactNode } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { SettingsForm, SettingsValueField } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PluginRegistryFace } from './registry-controller.ts'

/** Props the renderer binds for the plugin registry page. */
export type PluginRegistryCardProps =
  PropsRuntime<'plugins.item'>
  & PropsLocale<'settings.pluginRegistry'>
  & InjectFace<PluginRegistryFace>

/**
 * Render the page's one-liner or its settings form, as the Plugins page asks.
 * @param props - the view asked for, locale copy, the form snapshot, and its actions.
 * @returns the one-liner, or the form.
 */
export function PluginRegistryCard(props: PluginRegistryCardProps): ReactNode {
  const { t, edit, resetField } = props
  const state = props.usePluginRegistry(snapshot => snapshot)
  const editRegistry = useCallback((text: string) => { edit('registry', text) }, [edit])
  const resetRegistry = useCallback(() => { resetField('registry') }, [resetField])
  if (props.view === 'summary') return t('description')
  const labels = {
    unavailable: t('unavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving'),
  }
  return (
    <SettingsForm flushStart labels={labels} state={state} onSave={props.save} onDiscard={props.discard}>
      <SettingsValueField
        id="plugin-config-plugin-registry"
        label={t('registry')}
        hint={t('registryHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidRegistry')}
        disabled={!state.writable}
        {...state.registry}
        onEdit={editRegistry}
        onReset={resetRegistry}
      />
    </SettingsForm>
  )
}
