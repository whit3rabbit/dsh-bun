/** First-run step: points a user who has no model at the endpoint form, or at the page a plugin names. */

import { useCallback, useEffect, type ReactNode } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { EndpointsFace } from './EndpointsSection.tsx'

/** What the step needs beyond the Models page's own data. */
export interface SetupStepFace extends EndpointsFace {
  /**
   * Read when the user accepts, because plugins load in any order.
   * @returns the `settings.section` id to open instead of the endpoint form, if a plugin names one.
   */
  setupSection: () => string | undefined
}

/** Props the renderer binds for the step. */
export type SetupStepProps = PropsRuntime<'settings.onboarding'> & PropsLocale<'settings.endpoints'> & InjectFace<SetupStepFace>

/**
 * Render the step while no endpoint is saved and no model can be selected. In
 * any other case, including a failed read or read-only settings, the step
 * completes without showing anything.
 * @param props - onboarding owner callbacks, page snapshot hook, and page actions.
 * @returns the dialog, or null while the step reads or has nothing to ask.
 */
export function SetupStep(props: SetupStepProps): ReactNode {
  const { t, actions, complete, openSection, setupSection } = props
  const { status, writable, endpoints, selectable } = props.useEndpoints(snapshot => snapshot)
  const settled = status === 'ready' || status === 'error'
  const needed = status === 'ready' && writable && endpoints.length === 0 && selectable.every(group => group.models.length === 0)
  useEffect(() => { if (status === 'idle') actions.load() }, [actions, status])
  useEffect(() => { if (settled && !needed) complete() }, [complete, needed, settled])
  useEffect(() => {
    // An onboarding step owns the viewport, so nothing behind its dialog may take focus.
    const root = document.getElementById('root')
    if (!needed || root === null) return
    const previous = root.inert
    root.inert = true
    return () => { root.inert = previous }
  }, [needed])
  const add = useCallback(() => {
    complete()
    const section = setupSection()
    openSection(section ?? 'models')
    if (section === undefined) actions.add()
  }, [actions, complete, openSection, setupSection])
  if (!needed) return null
  return (
    <Modal open title={t('setupTitle')} closeLabel={t('close')} description={t('setupBody')} onClose={complete}
      footer={(
        <>
          <Button variant="outline" onClick={complete}>{t('setupLater')}</Button>
          <Button variant="primary" data-modal-autofocus onClick={add}>{t('add')}</Button>
        </>
      )} />
  )
}
