/** The form that adds or edits one endpoint. */

import { useId, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import clsx from 'clsx'
import { COMPATIBLE_APIS, HOSTED_SERVICES, type EndpointProblem, type EndpointService } from './endpoint.ts'
import type { EndpointForm as FormState, EndpointsActions } from './endpoints-controller.ts'
import type { EndpointsKey } from './locales.ts'
import { ModelPicker } from './ModelPicker.tsx'
import css from './Endpoints.module.css'

type T = TranslateNS<'settings.endpoints'>

const HOSTED_LABELS: Readonly<Record<string, EndpointsKey>> = { openai: 'serviceOpenai', anthropic: 'serviceAnthropic' }

const API_LABELS: Readonly<Record<string, EndpointsKey>> = {
  'openai-completions': 'serviceOpenaiCompletions',
  'openai-responses': 'serviceOpenaiResponses',
  'anthropic-messages': 'serviceAnthropicMessages',
}

/**
 * Name what an endpoint connects to.
 * @param service - a hosted service or a protocol.
 * @param t - locale reader.
 * @returns the localized name; an unlisted service or protocol shows its id.
 */
export function serviceName(service: EndpointService, t: T): string {
  if (service.kind === 'catalog') {
    const hosted = HOSTED_LABELS[service.provider]
    return hosted === undefined ? service.provider : t(hosted)
  }
  const api = API_LABELS[service.api]
  return api === undefined ? t('serviceOther', { api: service.api }) : t(api)
}

/** One labeled control with its hint, or the problem that replaces it. */
function Field({ id, label, hint, problem, children }: {
  id: string
  label: string
  hint?: string | undefined
  problem?: string | undefined
  children: ReactNode
}): ReactNode {
  const note = problem ?? hint
  return (
    <div className={css.field}>
      <label className={css.label} htmlFor={id}>{label}</label>
      {children}
      {note !== undefined && <p id={`${id}-note`} className={problem === undefined ? css.hint : css.error}>{note}</p>}
    </div>
  )
}

/** The select value of a service; parsed back by {@link serviceOf}. */
function serviceValue(service: EndpointService): string {
  return service.kind === 'catalog' ? `catalog:${service.provider}` : `compatible:${service.api}`
}

/** The service a select value names. */
function serviceOf(value: string): EndpointService {
  const name = value.slice(value.indexOf(':') + 1)
  return value.startsWith('catalog:') ? { kind: 'catalog', provider: name } : { kind: 'compatible', api: name }
}

/** The base-address hint for a service. */
function addressHint(service: EndpointService): EndpointsKey {
  if (service.kind === 'catalog') return 'baseUrlHintHosted'
  return service.api === 'anthropic-messages' ? 'baseUrlHintAnthropic' : 'baseUrlHintOpenai'
}

/** What an empty key field means for the open form. */
function keyHintOf({ draft, editing }: FormState): EndpointsKey {
  if (editing !== undefined && editing.keyRef === undefined) return 'keyNone'
  if (editing?.key?.configured === true) return 'keyStored'
  return draft.service.kind === 'catalog' ? 'keyHintHosted' : 'keyHint'
}

/**
 * Render the open form.
 * @param props.form - the open form.
 * @param props.available - hosted services without a saved endpoint.
 * @param props.actions - page actions.
 * @param props.t - locale reader.
 * @returns the form.
 */
export function EndpointForm({ form, available, actions, t }: {
  form: FormState
  available: readonly string[]
  actions: EndpointsActions
  t: T
}): ReactNode {
  const id = useId()
  const { draft, editing, listed, saving, failure } = form
  const { service } = draft
  const hosted = service.kind === 'catalog'
  const problem = (...candidates: EndpointProblem[]): string | undefined => {
    const found = candidates.find(candidate => form.problems.includes(candidate))
    return found === undefined ? undefined : t(found)
  }
  const addressProblem = problem('baseUrlMissing', 'baseUrlInvalid')
  const keyProblem = problem('keyMissing', 'keyInvalid')
  const modelsProblem = problem('modelsMissing', 'limitInvalid')
  const defaultProblem = problem('defaultMissing')
  const editsApi = editing !== undefined && service.kind === 'compatible'
  const apis = service.kind === 'compatible' && !COMPATIBLE_APIS.some(api => api === service.api)
    ? [...COMPATIBLE_APIS, service.api]
    : COMPATIBLE_APIS
  // A hosted service with nothing checked offers its whole list, so any of it may be the default.
  const offered = hosted && draft.models.length === 0 ? listed : draft.models
  const keyHint = keyHintOf(form)
  return (
    <form className={css.form} noValidate onSubmit={(event) => { event.preventDefault(); actions.save() }}>
      <h3 className={css.heading}>{editing === undefined ? t('addTitle') : t('editTitle', { name: editing.name })}</h3>
      {(editing === undefined || editsApi) && (
        <Field id={`${id}-service`} label={t('service')}>
          <select id={`${id}-service`} className={clsx(css.input, css.select)} disabled={saving} value={serviceValue(service)}
            onChange={(event) => { actions.changeService(serviceOf(event.target.value)) }}>
            {!editsApi && HOSTED_SERVICES.map((provider) => {
              const name = serviceName({ kind: 'catalog', provider }, t)
              const free = available.includes(provider)
              return <option key={provider} value={`catalog:${provider}`} disabled={!free}>{free ? name : t('serviceAdded', { service: name })}</option>
            })}
            {apis.map(api => <option key={api} value={`compatible:${api}`}>{serviceName({ kind: 'compatible', api }, t)}</option>)}
          </select>
        </Field>
      )}
      <Field id={`${id}-address`} label={t('baseUrl')} hint={t(addressHint(service))} problem={addressProblem}>
        <input id={`${id}-address`} className={css.input} type="url" autoComplete="off" spellCheck={false} disabled={saving}
          value={draft.baseURL} aria-invalid={addressProblem !== undefined} aria-describedby={`${id}-address-note`}
          onChange={(event) => { actions.change({ baseURL: event.target.value }) }} />
      </Field>
      <Field id={`${id}-key`} label={t('key')} hint={t(keyHint)} problem={keyProblem}>
        <input id={`${id}-key`} className={css.input} type="password" autoComplete="new-password" spellCheck={false} disabled={saving}
          value={draft.key} aria-invalid={keyProblem !== undefined} aria-describedby={`${id}-key-note`}
          onChange={(event) => { actions.change({ key: event.target.value }) }} />
      </Field>
      <Field id={`${id}-name`} label={t('name')} hint={t(hosted ? 'nameHintHosted' : 'nameHint')}>
        <input id={`${id}-name`} className={css.input} autoComplete="off" disabled={saving} value={draft.name}
          aria-describedby={`${id}-name-note`} onChange={(event) => { actions.change({ name: event.target.value }) }} />
      </Field>
      <div className={css.field} role="group" aria-labelledby={`${id}-models`}>
        <div className={css.fieldHead}>
          <span id={`${id}-models`} className={css.label}>{t('models')}</span>
          {!hosted && (
            <Button variant="outline" size="sm" disabled={saving || form.listing === 'loading'} onClick={actions.fetchModels}>
              {t(form.listing === 'loading' ? 'fetching' : 'fetchModels')}
            </Button>
          )}
        </div>
        <p className={css.hint}>{t(hosted ? 'modelsHintHosted' : 'modelsHintCompatible')}</p>
        {modelsProblem !== undefined && <p className={css.error} role="alert">{modelsProblem}</p>}
        {form.listingError !== undefined && <p className={css.error} role="alert">{t('fetchFailed', { error: form.listingError })}</p>}
        {form.listing === 'loaded' && listed.length === 0 && <p className={css.hint} role="status">{t('fetchedNone')}</p>}
        <ModelPicker form={form} actions={actions} t={t} />
      </div>
      {offered.length > 0 && (
        <Field id={`${id}-default`} label={t('setDefault')} hint={t('setDefaultHint')} problem={defaultProblem}>
          <select id={`${id}-default`} className={clsx(css.input, css.select)} disabled={saving} value={draft.defaultModel}
            aria-invalid={defaultProblem !== undefined} aria-describedby={`${id}-default-note`}
            onChange={(event) => { actions.change({ defaultModel: event.target.value }) }}>
            <option value="">{t(form.needsDefault ? 'defaultModelNone' : 'setDefaultKeep')}</option>
            {offered.map(model => <option key={model.id} value={model.id}>{model.name ?? model.id}</option>)}
          </select>
        </Field>
      )}
      {failure !== undefined && (
        <p className={css.error} role="alert">{failure === 'conflict' ? t('saveConflict') : t('saveFailed', { error: failure.message })}</p>
      )}
      <div className={css.actions}>
        <Button variant="outline" disabled={saving} onClick={actions.close}>{t('cancel')}</Button>
        <Button variant="primary" type="submit" disabled={saving}>{t(saving ? 'saving' : 'save')}</Button>
      </div>
    </form>
  )
}
