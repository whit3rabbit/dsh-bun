/** The form that adds or edits one endpoint. */

import { useId, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import clsx from 'clsx'
import { COMPATIBLE_APIS, hostOf, type EndpointOffer, type EndpointProblem, type EndpointService } from './endpoint.ts'
import type { EndpointForm as FormState, EndpointsActions } from './endpoints-controller.ts'
import type { EndpointsKey } from './locales.ts'
import { ModelPicker } from './ModelPicker.tsx'
import css from './Endpoints.module.css'

type T = TranslateNS<'settings.endpoints'>

/** Groups of the named services, in list order, with their headings. */
const GROUPS: readonly (readonly [EndpointOffer['group'], EndpointsKey])[] = [
  ['local', 'groupLocal'], ['gateway', 'groupGateway'], ['hosted', 'groupHosted'],
]

const API_LABELS: Readonly<Record<string, EndpointsKey>> = {
  'openai-completions': 'serviceOpenaiCompletions',
  'openai-responses': 'serviceOpenaiResponses',
  'anthropic-messages': 'serviceAnthropicMessages',
}

/**
 * Name what an endpoint connects to.
 * @param service - a hosted service or a protocol.
 * @param offer - the named service behind it, if any.
 * @param t - locale reader.
 * @returns the localized name; an unlisted service or protocol shows its id.
 */
export function serviceName(service: EndpointService, offer: EndpointOffer | undefined, t: T): string {
  if (service.kind === 'catalog') return offer?.name ?? service.provider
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

/** The select value of a service: a named one by its id, a protocol by its name. */
function serviceValue(service: EndpointService): string {
  if (service.kind === 'catalog') return `offer:${service.provider}`
  return service.offer === undefined ? `api:${service.api}` : `offer:${service.offer}`
}

/** The named services of one group. */
function OfferGroup({ group, label, offers, t }: {
  group: EndpointOffer['group']
  label: string
  offers: readonly EndpointOffer[]
  t: T
}): ReactNode {
  const members = offers.filter(offer => offer.group === group)
  if (members.length === 0) return null
  return (
    <optgroup label={label}>
      {members.map((offer) => {
        const name = offer.label === undefined ? offer.name : t('serviceLabeled', { service: offer.name, label: offer.label })
        // A catalog service has one address, so it can be added once.
        const taken = offer.added && offer.service.kind === 'catalog'
        return <option key={offer.id} value={serviceValue(offer.service)} disabled={taken}>{taken ? t('serviceAdded', { service: name }) : name}</option>
      })}
    </optgroup>
  )
}

/** The base-address hint for a service. */
function addressHint(service: EndpointService): EndpointsKey {
  if (service.kind === 'catalog') return 'baseUrlHintHosted'
  return service.api === 'anthropic-messages' ? 'baseUrlHintAnthropic' : 'baseUrlHintOpenai'
}

/** What an empty key field means for the open form. */
function keyHintOf({ draft, editing, offer }: FormState): EndpointsKey {
  if (editing?.keyless === true) return 'keyKeyless'
  if (editing !== undefined && editing.keyRef === undefined) return 'keyNone'
  if (editing?.key?.configured === true) return 'keyStored'
  if (offer?.keyless === true) return 'keyHintOptional'
  // A service with a page for creating keys needs one, so the advice for servers without keys is left out.
  return draft.service.kind === 'catalog' || offer?.keyURL !== undefined ? 'keyHintHosted' : 'keyHint'
}

/** What to do with the model list of the open form. */
function modelsHintOf({ draft: { service }, offer }: FormState): EndpointsKey {
  if (service.kind === 'catalog') return service.live === true ? 'modelsHintLive' : 'modelsHintHosted'
  return offer?.group === 'local' ? 'modelsHintLocal' : 'modelsHintCompatible'
}

/**
 * Render the open form.
 * @param props.form - the open form.
 * @param props.offers - services listed by name.
 * @param props.actions - page actions.
 * @param props.t - locale reader.
 * @returns the form.
 */
export function EndpointForm({ form, offers, actions, t }: {
  form: FormState
  offers: readonly EndpointOffer[]
  actions: EndpointsActions
  t: T
}): ReactNode {
  const id = useId()
  const { draft, editing, offer, listed, saving, failure } = form
  const { service } = draft
  const hosted = service.kind === 'catalog'
  const fetches = !hosted || service.live === true
  const problem = (...candidates: EndpointProblem[]): string | undefined => {
    const found = candidates.find(candidate => form.problems.includes(candidate))
    return found === undefined ? undefined : t(found)
  }
  const addressProblem = problem('baseUrlMissing', 'baseUrlInvalid')
  const keyProblem = problem('keyMissing', 'keyInvalid')
  const editsApi = editing !== undefined && service.kind === 'compatible'
  const apis = service.kind === 'compatible' && !COMPATIBLE_APIS.some(api => api === service.api)
    ? [...COMPATIBLE_APIS, service.api]
    : COMPATIBLE_APIS
  // An installed catalog with nothing checked is offered whole, so any of it may be the default. A live list may name
  // models the application does not know yet, which work only once they are checked.
  const offered = !fetches && draft.models.length === 0 ? listed : draft.models
  const defaultProblem = problem('defaultMissing')
  // Without a model to choose from there is no default field to show the problem under.
  const modelsProblem = problem('modelsMissing', 'limitInvalid') ?? (offered.length === 0 ? defaultProblem : undefined)
  const keyHint = keyHintOf(form)
  return (
    <form className={css.form} noValidate onSubmit={(event) => { event.preventDefault(); actions.save() }}>
      <h3 className={css.heading}>{editing === undefined ? t('addTitle') : t('editTitle', { name: editing.name })}</h3>
      {(editing === undefined || editsApi) && (
        <Field id={`${id}-service`} label={t('service')}>
          <select id={`${id}-service`} className={clsx(css.input, css.select)} disabled={saving} value={serviceValue(service)}
            onChange={({ target: { value } }) => {
              actions.changeService(offers.find(candidate => serviceValue(candidate.service) === value)?.service
                ?? { kind: 'compatible', api: value.slice('api:'.length) })
            }}>
            <optgroup label={t('groupCustom')}>
              {apis.map(api => <option key={api} value={`api:${api}`}>{serviceName({ kind: 'compatible', api }, undefined, t)}</option>)}
            </optgroup>
            {!editsApi && GROUPS.map(([group, heading]) => (
              <OfferGroup key={group} group={group} label={t(heading)} offers={offers} t={t} />
            ))}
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
        {offer?.keyURL !== undefined && (
          <a className={css.link} href={offer.keyURL} target="_blank" rel="noreferrer">{t('keyLink', { host: hostOf(offer.keyURL) })}</a>
        )}
      </Field>
      <Field id={`${id}-name`} label={t('name')} hint={t(hosted ? 'nameHintHosted' : 'nameHint')}>
        <input id={`${id}-name`} className={css.input} autoComplete="off" disabled={saving} value={draft.name}
          aria-describedby={`${id}-name-note`} onChange={(event) => { actions.change({ name: event.target.value }) }} />
      </Field>
      <div className={css.field} role="group" aria-labelledby={`${id}-models`}>
        <div className={css.fieldHead}>
          <span id={`${id}-models`} className={css.label}>{t('models')}</span>
          {fetches && (
            <Button variant="outline" size="sm" disabled={saving || form.listing === 'loading'} onClick={actions.fetchModels}>
              {t(form.listing === 'loading' ? 'fetching' : 'fetchModels')}
            </Button>
          )}
        </div>
        <p className={css.hint}>{t(modelsHintOf(form))}</p>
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
