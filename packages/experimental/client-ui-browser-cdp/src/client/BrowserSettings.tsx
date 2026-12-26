/** The browser's row page on the Plugins page: sites, written pages, and which browser runs. */
import { useCallback, useId, useState, type ReactNode } from 'react'
import { Button, IconTrashOutlineRegular, SettingsForm, SettingsValueField, Switch, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BrowserSettingsInjected, BrowserSettingsState, SitesField, SwitchField, TextField } from './settings-form.ts'
import css from './BrowserSettings.module.css'

export type BrowserSettingsProps = PropsRuntime<'plugins.row.config'> & PropsLocale<'browserPanel'> & InjectFace<BrowserSettingsInjected>

/** What every row reads and reports to. */
type Face = Pick<BrowserSettingsProps, 't' | 'change' | 'edit' | 'resetField' | 'addSite' | 'removeSite'> & {
  readonly state: BrowserSettingsState
  readonly disabled: boolean
}

const SITE_EXAMPLE = 'https://example.com'

function SwitchRow({ field, on = true, title, description, face }: {
  readonly field: SwitchField
  /** Value of the setting while the switch is on. */
  readonly on?: boolean
  readonly title: string
  readonly description: string
  readonly face: Face
}): ReactNode {
  const { change } = face
  const toggle = useCallback((checked: boolean): void => { change(field, checked === on) }, [change, field, on])
  return (
    <div className={css.row}>
      <div className={css.text}>
        <span className={css.title}>{title}</span>
        <p className={css.description}>{description}</p>
      </div>
      <Switch checked={face.state.switches[field] === on} disabled={face.disabled} label={title} onChange={toggle} />
    </div>
  )
}

function TextRow({ field, label, hint, invalidLabel, face }: {
  readonly field: TextField
  readonly label: string
  readonly hint: string
  readonly invalidLabel: string
  readonly face: Face
}): ReactNode {
  const { edit, resetField, t } = face
  const id = useId()
  const change = useCallback((text: string): void => { edit(field, text) }, [edit, field])
  const reset = useCallback((): void => { resetField(field) }, [resetField, field])
  return (
    <SettingsValueField id={id} label={label} hint={hint} {...face.state.texts[field]} invalidLabel={invalidLabel} disabled={face.disabled}
      overriddenLabel={t('settings.overridden')} resetLabel={t('settings.reset')} onEdit={change} onReset={reset} />
  )
}

function SiteList({ field, title, hint, face }: {
  readonly field: SitesField
  readonly title: string
  readonly hint: string
  readonly face: Face
}): ReactNode {
  const { t, disabled } = face
  const sites = face.state.sites[field]
  const labelId = useId()
  const messageId = useId()
  const [text, setText] = useState('')
  const [invalid, setInvalid] = useState(false)
  const { addSite } = face
  const submit = useCallback((): void => {
    const added = addSite(field, text)
    setInvalid(!added)
    if (added) setText('')
  }, [addSite, field, text])
  return (
    <div className={css.field}>
      <span className={css.title} id={labelId}>{title}</span>
      {sites.length > 0 && (
        <ul className={css.sites} aria-labelledby={labelId}>
          {sites.map(site => (
            <li key={site} className={css.site}>
              <span className={css.name}>{site}</span>
              <Tooltip label={t('settings.sites.remove', { site })} side="bottom" delayMs={500}>
                <button type="button" className={css.iconButton} aria-label={t('settings.sites.remove', { site })}
                  disabled={disabled} onClick={() => { face.removeSite(field, site) }}>
                  <IconTrashOutlineRegular size={14} />
                </button>
              </Tooltip>
            </li>
          ))}
        </ul>
      )}
      <div className={css.addRow}>
        <input className={css.input} type="text" value={text} placeholder={SITE_EXAMPLE} aria-label={t('settings.sites.address', { list: title })}
          aria-invalid={invalid || undefined} aria-describedby={messageId} disabled={disabled}
          autoComplete="off" autoCapitalize="none" spellCheck={false}
          onChange={(event) => { setText(event.target.value); setInvalid(false) }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            submit()
          }} />
        <Button variant="outline" className={css.add} disabled={disabled || text.trim() === ''} onClick={submit}>{t('settings.sites.add')}</Button>
      </div>
      <p id={messageId} className={invalid ? css.invalid : css.description} role={invalid ? 'alert' : undefined}>
        {invalid ? t('settings.sites.invalid', { example: SITE_EXAMPLE }) : hint}
      </p>
    </div>
  )
}

/**
 * Render the browser's settings, staged until one save. The summary view names what they cover.
 * @param props - the Plugins page view, the staged form with its actions, and copy.
 * @returns the row page's form, or the summary line.
 */
export function BrowserSettings(props: BrowserSettingsProps): ReactNode {
  const { t } = props
  const state = props.useSettings(value => value)
  if (props.view === 'summary') return t('settings.summary')
  const labels = {
    unavailable: t('settings.unavailable'), readOnly: t('settings.readOnly'), saveFailed: t('settings.saveFailed'),
    save: t('settings.save'), saving: t('settings.saving'),
  }
  const face = { ...props, state, disabled: !state.writable || state.saving }
  return (
    <SettingsForm labels={labels} state={state} onSave={props.save} onDiscard={props.discard}>
      <SwitchRow field="localOnly" title={t('settings.localOnly')} description={t('settings.localOnly.hint')} face={face} />
      <SwitchRow field="allowLoopbackWithoutPrompt" title={t('settings.loopback')} description={t('settings.loopback.hint')} face={face} />
      <SiteList field="allowedOrigins" title={t('settings.allowed')} hint={t('settings.allowed.hint')} face={face} />
      <SiteList field="blockedOrigins" title={t('settings.blocked')} hint={t('settings.blocked.hint')} face={face} />
      <SwitchRow field="openWrittenPages" title={t('settings.written')} description={t('settings.written.hint')} face={face} />
      <SwitchRow field="headless" on={false} title={t('settings.window')} description={t('settings.window.hint')} face={face} />
      <TextRow field="executablePath" label={t('settings.executable')} hint={t('settings.executable.hint')} invalidLabel="" face={face} />
      <TextRow field="cdpEndpoint" label={t('settings.endpoint')} hint={t('settings.endpoint.hint')}
        invalidLabel={t('settings.endpoint.invalid')} face={face} />
      <p className={css.description}>{t('settings.restart')}</p>
    </SettingsForm>
  )
}
