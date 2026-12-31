/** The browser's settings on its bundle's page: sites, written pages, and which browser runs. */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, IconCopyOutlineRegular, IconTrashOutlineRegular, SettingsForm, SettingsValueField, Switch, Tooltip, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BrowserStatus, EndpointTestResult } from '../types.ts'
import type { BrowserSettingsInjected, BrowserSettingsState, SitesField, SwitchField, TextField } from './settings-form.ts'
import css from './BrowserSettings.module.css'

export type BrowserSettingsProps = PropsRuntime<'plugins.bundle.config'> & PropsLocale<'browserPanel'> & InjectFace<BrowserSettingsInjected>

/** What every row reads and reports to. */
type Face = Pick<BrowserSettingsProps, 't' | 'change' | 'edit' | 'resetField' | 'addSite' | 'removeSite'> & {
  readonly state: BrowserSettingsState
  readonly disabled: boolean
}

const SITE_EXAMPLE: Readonly<Record<SitesField, string>> = {
  allowedOrigins: 'https://example.com',
  blockedOrigins: 'example.com',
}

function cdpCommand(): string {
  const flags = '--remote-debugging-port=9222 --user-data-dir=/tmp/agent-chrome --webrtc-ip-handling-policy=disable_non_proxied_udp --disable-features=HttpsUpgrades,HttpsFirstBalancedMode'
  const platform = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (/Mac/iu.test(platform)) return `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ${flags}`
  if (/Win/iu.test(platform)) return `"%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" ${flags.replace('/tmp/agent-chrome', '%TEMP%\\agent-chrome')}`
  return `chromium ${flags}`
}

function SwitchRow({ field, on = true, disabled: rowDisabled = false, title, description, face }: {
  readonly field: SwitchField
  /** Value of the setting while the switch is on. */
  readonly on?: boolean
  readonly disabled?: boolean
  readonly title: string
  readonly description: string
  readonly face: Face
}): ReactNode {
  const { change } = face
  const toggle = useCallback((checked: boolean): void => { change(field, checked === on) }, [change, field, on])
  return (
    <div className={rowDisabled ? `${css.row} ${css.dimmed}` : css.row}>
      <div className={css.text}>
        <span className={css.title}>{title}</span>
        <p className={css.description}>{description}</p>
      </div>
      <Switch checked={face.state.switches[field] === on} disabled={face.disabled || rowDisabled} label={title} onChange={toggle} />
    </div>
  )
}

function TextRow({ field, disabled: rowDisabled = false, label, hint, invalidLabel, face }: {
  readonly field: TextField
  readonly disabled?: boolean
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
    // The shared field draws a divider after another one, which no other row here has.
    <div className={rowDisabled ? css.dimmed : undefined}>
      <SettingsValueField id={id} label={label} hint={hint} invalidLabel={invalidLabel} {...face.state.texts[field]}
        disabled={face.disabled || rowDisabled} overriddenLabel={t('settings.overridden')} resetLabel={t('settings.reset')} onEdit={change} onReset={reset} />
    </div>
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
  const example = SITE_EXAMPLE[field]
  const [text, setText] = useState('')
  const [problem, setProblem] = useState<'invalid' | 'duplicate' | undefined>()
  const { addSite } = face
  const submit = useCallback((): void => {
    const added = addSite(field, text)
    if (added === 'duplicate') {
      setProblem('duplicate')
      return
    }
    setProblem(added ? undefined : 'invalid')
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
        <input className={css.input} type="text" value={text} placeholder={example} aria-label={t('settings.sites.address', { list: title })}
          aria-invalid={problem === 'invalid' || undefined} aria-describedby={messageId} disabled={disabled}
          autoComplete="off" autoCapitalize="none" spellCheck={false}
          onChange={(event) => { setText(event.target.value); setProblem(undefined) }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            submit()
          }} />
        <Button variant="outline" className={css.add} disabled={disabled || text.trim() === ''} onClick={submit}>{t('settings.sites.add')}</Button>
      </div>
      <p id={messageId} className={problem !== undefined ? css.invalid : css.description} role={problem !== undefined ? 'alert' : undefined}>
        {problem === 'duplicate' ? t('settings.sites.duplicate')
          : problem === 'invalid' ? t(field === 'blockedOrigins' ? 'settings.sites.invalidBlocked' : 'settings.sites.invalid', { example })
            : hint}
      </p>
    </div>
  )
}

function StatusBanner({ status, checking, onRedetect, t }: {
  readonly status: BrowserStatus
  readonly checking: boolean
  readonly onRedetect?: (() => void) | undefined
  readonly t: BrowserSettingsProps['t']
}): ReactNode {
  const message = status.available
    ? status.mode === 'cdp' ? t('settings.status.cdp', { target: status.target ?? '' })
      : t('settings.status.found', { target: status.target ?? '' })
    : status.error ?? t('settings.status.missing')
  return (
    <div className={status.available ? css.statusOk : css.statusWarn} role={status.available ? 'status' : 'alert'}>
      <span className={css.statusText}>{message}</span>
      {onRedetect !== undefined && (
        <Button size="sm" variant="outline" disabled={checking} onClick={onRedetect}>
          {t('settings.redetect')}
        </Button>
      )}
    </div>
  )
}

/**
 * Render the browser's settings, staged until one save.
 * @param props - the staged form with its actions, and copy.
 * @returns the form.
 */
export function BrowserSettings(props: BrowserSettingsProps): ReactNode {
  const { t, loadStatus, testEndpoint } = props
  const state = props.useSettings(value => value)
  const [status, setStatus] = useState<BrowserStatus | undefined>()
  const [checking, setChecking] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<EndpointTestResult | undefined>()
  const [copied, setCopied] = useState(false)
  const wasSaving = useRef(false)
  const endpointField = state.texts.cdpEndpoint
  const endpointValue = endpointField.text.trim()
  const usingEndpoint = endpointValue !== ''
  const command = cdpCommand()

  const refreshStatus = useCallback(async (refresh: boolean): Promise<void> => {
    if (loadStatus === undefined) return
    setChecking(true)
    try {
      const next = await loadStatus(refresh)
      if (next !== undefined) setStatus(next)
    } finally {
      setChecking(false)
    }
  }, [loadStatus])

  useEffect(() => { void refreshStatus(false) }, [refreshStatus])
  useEffect(() => {
    if (wasSaving.current && !state.saving && !state.failed) void refreshStatus(false)
    wasSaving.current = state.saving
  }, [state.saving, state.failed, refreshStatus])

  useEffect(() => { setTestResult(undefined) }, [endpointValue])

  const handleRedetect = useCallback((): void => { void refreshStatus(true) }, [refreshStatus])

  const runTest = useCallback((): void => {
    if (testEndpoint === undefined || endpointValue === '' || endpointField.invalid) return
    setTesting(true)
    setTestResult(undefined)
    void testEndpoint(endpointValue).then(setTestResult).finally(() => { setTesting(false) })
  }, [testEndpoint, endpointValue, endpointField.invalid])

  const copyCommand = useCallback(async (): Promise<void> => {
    const ok = await writeClipboard(command)
    if (ok) {
      setCopied(true)
      setTimeout(() => { setCopied(false) }, 1_500)
    }
  }, [command])

  const labels = {
    unavailable: t('settings.unavailable'), readOnly: t('settings.readOnly'), saveFailed: t('settings.saveFailed'),
    save: t('settings.save'), saving: t('settings.saving'),
  }
  const face = { ...props, state, disabled: !state.writable || state.saving }
  return (
    <SettingsForm labels={labels} state={state} onSave={props.save} onDiscard={props.discard}>
      {status !== undefined && (
        <StatusBanner status={status} checking={checking} onRedetect={loadStatus === undefined ? undefined : handleRedetect} t={t} />
      )}
      <SwitchRow field="localOnly" title={t('settings.localOnly')} description={t('settings.localOnly.hint')} face={face} />
      <SwitchRow field="allowLoopbackWithoutPrompt" title={t('settings.loopback')} description={t('settings.loopback.hint')} face={face} />
      <SiteList field="allowedOrigins" title={t('settings.allowed')} hint={t('settings.allowed.hint')} face={face} />
      <SiteList field="blockedOrigins" title={t('settings.blocked')} hint={t('settings.blocked.hint')} face={face} />
      <SwitchRow field="openWrittenPages" title={t('settings.written')} description={t('settings.written.hint')} face={face} />
      <SwitchRow field="headless" on={false} disabled={usingEndpoint} title={t('settings.window')} description={t('settings.window.hint')} face={face} />
      <TextRow field="executablePath" disabled={usingEndpoint} label={t('settings.executable')} hint={t('settings.executable.hint')} invalidLabel="" face={face} />
      <TextRow field="cdpEndpoint" label={t('settings.endpoint')} hint={t('settings.endpoint.hint')}
        invalidLabel={t('settings.endpoint.invalid')} face={face} />
      <div className={css.endpointTools}>
        {testEndpoint !== undefined && (
          <div className={css.endpointActions}>
            <Button size="sm" variant="outline" disabled={testing || !usingEndpoint || endpointField.invalid} onClick={runTest}>
              {t(testing ? 'settings.endpoint.testing' : 'settings.endpoint.test')}
            </Button>
            {testResult !== undefined && (
              <span className={testResult.ok ? css.testOk : css.invalid} role={testResult.ok ? 'status' : 'alert'}>
                {testResult.ok ? t('settings.endpoint.ok', { product: testResult.product ?? 'Chromium' }) : testResult.error}
              </span>
            )}
          </div>
        )}
        <details className={css.guide}>
          <summary className={css.guideSummary}>{t('settings.endpoint.guide')}</summary>
          <p className={css.description}>{t('settings.endpoint.guideBody')}</p>
          <div className={css.commandRow}>
            <code className={css.command}>{command}</code>
            <Tooltip label={t(copied ? 'settings.endpoint.copied' : 'settings.endpoint.copy')} side="bottom" delayMs={300}>
              <button type="button" className={css.iconButton} aria-label={t('settings.endpoint.copy')} onClick={() => { void copyCommand() }}>
                <IconCopyOutlineRegular size={14} />
              </button>
            </Tooltip>
          </div>
        </details>
      </div>
      <p className={css.description}>{t('settings.restart')}</p>
    </SettingsForm>
  )
}
