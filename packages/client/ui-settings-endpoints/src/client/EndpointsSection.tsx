/** The Models settings page: default and auxiliary model, saved endpoints, and the add or edit form. */

import { useCallback, useEffect, useId, type ReactNode } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { Button, IconPlusOutlineRegular, Modal, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import clsx from 'clsx'
import { EndpointForm, serviceName } from './EndpointForm.tsx'
import type { EndpointRow, EndpointsActions, EndpointsState } from './endpoints-controller.ts'
import css from './Endpoints.module.css'

type T = TranslateNS<'settings.endpoints'>

/** What the plugin injects into the page. */
export interface EndpointsFace {
  readonly actions: EndpointsActions
  readonly hooks: { readonly endpoints: SnapshotStore<EndpointsState> }
}

/** Props the renderer binds for the page. */
export type EndpointsSectionProps = PropsRuntime<'settings.section'> & PropsLocale<'settings.endpoints'> & InjectFace<EndpointsFace>

/** How many models an endpoint offers. */
function modelCount(row: EndpointRow, t: T): string {
  if (row.models.length === 0) return t('allModels')
  return row.models.length === 1 ? t('oneModel') : t('modelCount', { count: row.models.length })
}

/** Option value of one provider's model. */
function valueOf(provider: string, model: string): string {
  return JSON.stringify([provider, model])
}

/** The provider and model behind an option value, or undefined for an option that names none. */
function routeOf(selectable: EndpointsState['selectable'], value: string): { provider: string; model: string } | undefined {
  return selectable.flatMap(group => group.models.map(model => ({ provider: group.id, model: model.id })))
    .find(route => valueOf(route.provider, route.model) === value)
}

/** Every selectable model, grouped by endpoint. */
function ModelOptions({ selectable }: { selectable: EndpointsState['selectable'] }): ReactNode {
  return selectable.map(group => (
    <optgroup key={group.id} label={group.name}>
      {group.models.map(model => <option key={model.id} value={valueOf(group.id, model.id)}>{model.name}</option>)}
    </optgroup>
  ))
}

/** The model new sessions start with. */
function DefaultModel({ state, actions, t }: { state: EndpointsState; actions: EndpointsActions; t: T }): ReactNode {
  const id = useId()
  const { selectable, defaultModel } = state
  const unusable = defaultModel.provider === '' && defaultModel.model === ''
    ? t('defaultModelNone')
    : t('defaultModelUnavailable', { ...defaultModel })
  const selected = defaultModel.usable ? valueOf(defaultModel.provider, defaultModel.model) : ''
  return (
    <div className={css.field}>
      <label className={css.heading} htmlFor={id}>{t('defaultModel')}</label>
      {selectable.every(group => group.models.length === 0) ? <p className={css.hint}>{t('defaultModelEmpty')}</p> : (
        <>
          <select id={id} className={clsx(css.input, css.select)} disabled={!state.writable} aria-describedby={`${id}-note`}
            value={selected}
            onChange={(event) => {
              const chosen = routeOf(selectable, event.target.value)
              if (chosen !== undefined) actions.setDefault(chosen.provider, chosen.model)
            }}>
            {!defaultModel.usable && <option value="" disabled>{unusable}</option>}
            <ModelOptions selectable={selectable} />
          </select>
          <p id={`${id}-note`} className={css.hint}>{t('defaultModelHint')}</p>
        </>
      )}
      {state.defaultError !== undefined && <p className={css.error} role="alert">{t('defaultFailed', { error: state.defaultError })}</p>}
    </div>
  )
}

/** The model shared by session titles and other small tasks. */
function AuxiliaryModel({ state, auxiliary, actions, t }: {
  state: EndpointsState
  auxiliary: NonNullable<EndpointsState['auxiliary']>
  actions: EndpointsActions
  t: T
}): ReactNode {
  const id = useId()
  const { chosen, followsConversation } = auxiliary
  const selected = chosen === undefined ? '' : valueOf(chosen.provider, chosen.model)
  return (
    <div className={css.field}>
      <label className={css.heading} htmlFor={id}>{t('auxiliaryModel')}</label>
      <select id={id} className={clsx(css.input, css.select)} disabled={!state.writable} aria-describedby={`${id}-note`}
        value={selected} onChange={(event) => { actions.setAuxiliary(routeOf(state.selectable, event.target.value)) }}>
        <option value="">{t(followsConversation ? 'auxiliaryConversation' : 'auxiliaryAutomatic')}</option>
        {chosen?.usable === false && <option value={selected} disabled>{t('defaultModelUnavailable', { ...chosen })}</option>}
        <ModelOptions selectable={state.selectable} />
      </select>
      <p id={`${id}-note`} className={css.hint}>{t('auxiliaryHint')}</p>
      {state.auxiliaryError !== undefined && <p className={css.error} role="alert">{t('auxiliaryFailed', { error: state.auxiliaryError })}</p>}
    </div>
  )
}

/** One saved endpoint. */
function Endpoint({ row, writable, actions, t }: { row: EndpointRow; writable: boolean; actions: EndpointsActions; t: T }): ReactNode {
  const edit = useCallback(() => { actions.edit(row) }, [actions, row])
  const remove = useCallback(() => { actions.askRemove(row) }, [actions, row])
  return (
    <li className={css.card}>
      <div className={css.identity}>
        <span className={css.name}>{row.name}</span>
        {row.key?.configured === false && <Tag tone="warning">{t('keyMissingTag')}</Tag>}
        <span className={css.meta}>{[serviceName(row.service, t), row.baseURL, modelCount(row, t)].filter(part => part !== '').join(' · ')}</span>
        {row.error !== undefined && <span className={css.error}>{t('invalidEndpoint', { error: row.error })}</span>}
      </div>
      {writable && (
        <div className={css.actions}>
          <Button size="sm" variant="outline" aria-label={t('editNamed', { name: row.name })} onClick={edit}>{t('edit')}</Button>
          {row.removable && (
            <Button size="sm" variant="ghost" aria-label={t('removeNamed', { name: row.name })} onClick={remove}>{t('remove')}</Button>
          )}
        </div>
      )}
    </li>
  )
}

/** The question asked before an endpoint is removed. */
function RemovalDialog({ removal, actions, t }: {
  removal: NonNullable<EndpointsState['removal']>
  actions: EndpointsActions
  t: T
}): ReactNode {
  const { row, busy, error } = removal
  return (
    <Modal open tone="warning" title={t('removeTitle', { name: row.name })} closeLabel={t('close')} description={t('removeBody')}
      onClose={actions.cancelRemove}
      footer={(
        <>
          <Button variant="outline" disabled={busy} data-modal-autofocus onClick={actions.cancelRemove}>{t('cancel')}</Button>
          <Button variant="primary" disabled={busy} onClick={actions.confirmRemove}>{t(busy ? 'removing' : 'remove')}</Button>
        </>
      )}>
      {error !== undefined && <p className={css.error} role="alert">{t('removeFailed', { error })}</p>}
    </Modal>
  )
}

/**
 * Render the Models page.
 * @param props - locale reader, page snapshot hook, and page actions.
 * @returns the page.
 */
export function EndpointsSection(props: EndpointsSectionProps): ReactNode {
  const { t, actions } = props
  const state = props.useEndpoints(snapshot => snapshot)
  useEffect(() => { actions.load() }, [actions])
  const { form, removal, writable } = state
  return (
    <section className={css.page}>
      <header className={css.field}>
        <h2 className={css.title}>{t('title')}</h2>
        <p className={css.intro}>{t('intro')}</p>
      </header>
      {(state.status === 'idle' || state.status === 'loading') && <p className={css.hint} role="status">{t('loading')}</p>}
      {state.status === 'error' && (
        <div className={css.field} role="alert">
          <p className={css.error}>{t('loadFailed', { error: state.error ?? '' })}</p>
          <div className={css.actions}><Button variant="outline" size="sm" onClick={actions.load}>{t('retry')}</Button></div>
        </div>
      )}
      {state.status === 'ready' && (
        <>
          {!writable && <p className={css.hint} role="status">{t('readOnly')}</p>}
          <DefaultModel state={state} actions={actions} t={t} />
          {state.auxiliary !== undefined && <AuxiliaryModel state={state} auxiliary={state.auxiliary} actions={actions} t={t} />}
          <div className={css.group}>
            <h3 className={css.heading}>{t('endpoints')}</h3>
            {state.endpoints.length === 0 && form === undefined && <p className={css.hint}>{t('empty')}</p>}
            <ul className={css.rows}>
              {state.endpoints.map(row => form?.editing?.id === row.id
                ? <li key={row.id}><EndpointForm form={form} available={state.available} actions={actions} t={t} /></li>
                : <Endpoint key={row.id} row={row} writable={writable && form === undefined} actions={actions} t={t} />)}
              {form !== undefined && form.editing === undefined && (
                <li><EndpointForm form={form} available={state.available} actions={actions} t={t} /></li>
              )}
            </ul>
            {writable && form === undefined && (
              <button type="button" className={css.add} onClick={actions.add}><IconPlusOutlineRegular size={14} />{t('add')}</button>
            )}
          </div>
        </>
      )}
      {removal !== undefined && <RemovalDialog removal={removal} actions={actions} t={t} />}
    </section>
  )
}
