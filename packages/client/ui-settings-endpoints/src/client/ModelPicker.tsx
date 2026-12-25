/** The form's model list: search, check, add by ID, and per-model limits. */

import { useCallback, useId, useMemo, useState, type ReactNode } from 'react'
import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import {
  UNKNOWN_CONTEXT_WINDOW, acceptsImages, parseTokens, reasons, withImages, withReasoning, type EndpointModel,
} from './endpoint.ts'
import type { EndpointForm, EndpointsActions } from './endpoints-controller.ts'
import css from './Endpoints.module.css'

/** List length above which the search field appears. */
const SEARCH_FROM = 8

type T = TranslateNS<'settings.endpoints'>

/** One token limit. The text stays as typed, so `128K` is readable while the model holds its count. */
function TokenField({ label, name, value, placeholder, disabled, onChange, t }: {
  label: string
  /** Accessible name, which also names the model. */
  name: string
  value: number | undefined
  placeholder?: string
  disabled: boolean
  onChange: (tokens: number | undefined) => void
  t: T
}): ReactNode {
  const [text, setText] = useState(() => value === undefined || Number.isNaN(value) ? '' : String(value))
  const invalid = Number.isNaN(value)
  const id = useId()
  return (
    <div className={css.field}>
      <label className={css.label} htmlFor={id}>{label}</label>
      <input id={id} className={css.input} autoComplete="off" spellCheck={false} disabled={disabled} value={text} aria-label={name}
        aria-invalid={invalid} aria-describedby={invalid ? `${id}-note` : undefined} placeholder={placeholder}
        onChange={(event) => { setText(event.target.value); onChange(parseTokens(event.target.value)) }}
        onBlur={() => { if (value !== undefined && !invalid) setText(String(value)) }} />
      {invalid && <p id={`${id}-note`} className={css.error}>{t('limitInvalid')}</p>}
    </div>
  )
}

/** Limits and abilities of one chosen model, which a declared endpoint has no catalog for. */
function ModelFields({ model, contextWindow, disabled, actions, t }: {
  model: EndpointModel
  /** Context window stored while the field is empty. */
  contextWindow: number
  disabled: boolean
  actions: EndpointsActions
  t: T
}): ReactNode {
  const setContextWindow = useCallback((tokens: number | undefined) => {
    actions.changeModel({ ...model, contextWindow: tokens })
  }, [actions, model])
  const setMaxTokens = useCallback((maxTokens: number | undefined) => {
    actions.changeModel({ ...model, maxTokens })
  }, [actions, model])
  const setImages = useCallback((images: boolean) => { actions.changeModel(withImages(model, images)) }, [actions, model])
  const setReasoning = useCallback((reasoning: boolean) => { actions.changeModel(withReasoning(model, reasoning)) }, [actions, model])
  return (
    <div className={css.modelFields}>
      <TokenField label={t('contextWindow')} name={t('contextWindowNamed', { model: model.id })} value={model.contextWindow}
        placeholder={String(contextWindow)} disabled={disabled} onChange={setContextWindow} t={t} />
      <TokenField label={t('maxTokens')} name={t('maxTokensNamed', { model: model.id })} value={model.maxTokens}
        disabled={disabled} onChange={setMaxTokens} t={t} />
      <div className={css.modelAbilities}>
        <Checkbox label={t('images')} title={t('imagesNamed', { model: model.id })} disabled={disabled} checked={acceptsImages(model)}
          onChange={setImages} />
        <Checkbox label={t('reasoning')} title={t('reasoningNamed', { model: model.id })} disabled={disabled} checked={reasons(model)}
          onChange={setReasoning} />
      </div>
    </div>
  )
}

/** One listed or chosen model; a chosen one of a declared endpoint also shows its fields. */
function ModelRow({ row, chosen, contextWindow, disabled, actions, t }: {
  row: EndpointModel
  chosen: EndpointModel | undefined
  /** Default for a declared endpoint's model; absent when a catalog knows the models. */
  contextWindow: number | undefined
  disabled: boolean
  actions: EndpointsActions
  t: T
}): ReactNode {
  const toggle = useCallback(() => { actions.toggleModel(row.id) }, [actions, row.id])
  return (
    <li className={css.model}>
      <Checkbox label={row.id} title={row.name} disabled={disabled} checked={chosen !== undefined} onChange={toggle} />
      {contextWindow !== undefined && chosen !== undefined && (
        <ModelFields model={chosen} contextWindow={contextWindow} disabled={disabled} actions={actions} t={t} />
      )}
    </li>
  )
}

/**
 * Render the models of the open form.
 * @param props.form - the open form.
 * @param props.actions - page actions.
 * @param props.t - locale reader.
 * @returns the list, its search, and the field that adds a model by ID.
 */
export function ModelPicker({ form, actions, t }: { form: EndpointForm; actions: EndpointsActions; t: T }): ReactNode {
  const [query, setQuery] = useState('')
  const [typed, setTyped] = useState('')
  const { draft, offer, listed, saving } = form
  const contextWindow = draft.service.kind === 'compatible' ? offer?.contextWindow ?? UNKNOWN_CONTEXT_WINDOW : undefined
  const rows = useMemo(() => {
    const reported = new Set(listed.map(model => model.id))
    return [...draft.models.filter(model => !reported.has(model.id)), ...listed]
  }, [draft.models, listed])
  const index = useMemo(() => new TextSearchIndex(rows, model => ({ fuzzy: [model.id, model.name] })), [rows])
  const shown = query.trim() === '' ? rows : index.search(query)
  const add = useCallback(() => {
    const id = typed.trim()
    if (id === '') return
    if (!draft.models.some(model => model.id === id)) actions.toggleModel(id)
    setTyped('')
  }, [actions, draft.models, typed])
  return (
    <>
      {rows.length > SEARCH_FROM && (
        <input className={css.input} type="search" value={query} placeholder={t('searchModels')} aria-label={t('searchModels')}
          onChange={(event) => { setQuery(event.target.value) }}
          onKeyDown={(event) => {
            // Enter narrows the list; it must not submit the form around it.
            if (event.key === 'Enter') event.preventDefault()
          }} />
      )}
      {shown.length > 0 && (
        <ul className={css.modelList}>
          {shown.map(row => (
            <ModelRow key={row.id} row={row} chosen={draft.models.find(model => model.id === row.id)} contextWindow={contextWindow}
              disabled={saving} actions={actions} t={t} />
          ))}
        </ul>
      )}
      {shown.length === 0 && rows.length > 0 && <p className={css.hint} role="status">{t('noMatch')}</p>}
      <div className={css.addModel}>
        <input className={css.input} value={typed} disabled={saving} placeholder={t('addModel')} aria-label={t('addModel')}
          onChange={(event) => { setTyped(event.target.value) }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            // Enter adds the model instead of submitting the form.
            event.preventDefault()
            add()
          }} />
        <Button variant="outline" size="sm" disabled={saving || typed.trim() === ''} onClick={add}>{t('addModelAction')}</Button>
      </div>
    </>
  )
}
