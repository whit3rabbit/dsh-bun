/** Sidebar panel of a Session's built-in browser: its tabs, an address field, and the page itself. */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import {
  Button, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular, IconCursorOutlineRegular,
  IconFullscreenOutlineRegular,
  IconPlusOutlineRegular, IconRefreshOutlineRegular, IconStopFillRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BrowserView } from '../types.ts'
import css from './BrowserPanel.module.css'
import { elementLabel } from './element-quote.ts'
import type { BrowserFailure, BrowserInjected } from './face.ts'
import { completeAddress } from './input.ts'
import { FAILURES } from './locales.ts'
import { PageView, type ElementPicking } from './PageView.tsx'

/** Panel props assembled by the sidebar. */
export type BrowserPanelProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'browserPanel'> & InjectFace<BrowserInjected>

const STOPPED: BrowserView = { running: false, tabs: [] }

const BLANK = 'about:blank'

function siteOf(url: string | undefined): string {
  return url !== undefined && URL.canParse(url) ? new URL(url).origin : ''
}

/**
 * Show the tab used last, or one the person picked until the agent moves to another.
 * @param props - browser state, operations, and copy.
 * @returns the panel.
 */
export function BrowserPanel(props: BrowserPanelProps): ReactNode {
  const { useBrowser, useTabInfo, open, go, history, close, resize, stop, openSettings, redetect, describe, quote, pageAddress, t } = props
  const { tab: seat } = useTabInfo()
  const view = useBrowser(state => state.view) ?? STOPPED
  const [picked, setPicked] = useState<{ readonly id: string; readonly instead: string | undefined }>()
  const chosen = picked?.instead === view.current ? view.tabs.find(tab => tab.id === picked?.id) : undefined
  if (picked !== undefined && chosen === undefined) setPicked(undefined)
  const shown = chosen ?? view.tabs.find(tab => tab.id === view.current)
  const shownId = shown?.id
  const [toolbar, setToolbar] = useState<{
    tabId: string | undefined
    draft?: string | undefined
    pending?: Promise<BrowserFailure | undefined> | undefined
    failure?: BrowserFailure | undefined
  }>({ tabId: shownId })
  const { draft, pending, failure } = toolbar
  const busy = pending !== undefined
  if (toolbar.tabId !== shownId) {
    // Opening the first address creates a tab before navigation finishes.
    const starting = toolbar.tabId === undefined && busy
    setToolbar(starting ? { ...toolbar, tabId: shownId } : { tabId: shownId })
  }
  const area = useRef<HTMLDivElement>(null)
  const pickButton = useRef<HTMLButtonElement>(null)
  const [pickingIn, setPickingIn] = useState<string>()
  const [pickResult, setPickResult] = useState('')
  const shownUrl = shown?.url ?? ''
  const picking = useMemo((): ElementPicking | undefined => shownId === undefined || pickingIn !== shownId ? undefined : {
    describe: at => describe(shownId, at),
    onEnd: (element) => {
      setPickingIn(undefined)
      const added = element !== undefined && quote(element, { id: shownId, url: shownUrl })
      setPickResult(element === undefined ? '' : t(added ? 'pick.added' : 'pick.failed', { name: elementLabel(element) }))
      // The message box has the focus after it took the element.
      if (!added) pickButton.current?.focus()
    },
  }, [shownId, pickingIn, shownUrl, describe, quote, t])
  const run = useCallback(async (operation: Promise<BrowserFailure | undefined>, visiting = false): Promise<void> => {
    setToolbar(previous => ({ ...previous, pending: operation, failure: undefined }))
    const failed = await operation
    setToolbar((previous) => {
      if (previous.pending !== operation) return previous
      const clear = visiting && failed === undefined && previous.draft === draft
      return { ...previous, pending: undefined, failure: failed, draft: clear ? undefined : previous.draft }
    })
  }, [draft])
  const reload = useCallback(() => { if (shownId !== undefined) void run(history(shownId, 'reload')) }, [run, history, shownId])
  useEffect(() => seat.actions.bindCommands({ refresh: reload }), [seat.actions, reload])
  const visit = useCallback((address: string) => run(go(shownId, address), true), [run, go, shownId])
  const setDraft = (value: string | undefined): void => { setToolbar(previous => ({ ...previous, draft: value })) }
  const submit = (event: SyntheticEvent): void => {
    event.preventDefault()
    const address = draft ?? shown?.url ?? ''
    if (address.trim() !== '' && !busy) void visit(completeAddress(address))
  }
  const fit = (): void => {
    if (area.current !== null && shownId !== undefined) void run(resize(shownId, area.current.clientWidth, area.current.clientHeight))
  }
  // An address that led to another site fails too, and only the refusal says which site to ask about.
  const refused = failure === undefined || failure.reason === 'NEEDS_REQUEST_ACCESS' ? shown?.refused : undefined
  const refusedUrl = refused?.url
  const askRefused = useCallback(() => { if (refusedUrl !== undefined) void visit(refusedUrl) }, [visit, refusedUrl])
  const problem = refused === undefined ? failure : { reason: refused.code, message: refused.url }
  const copy = problem === undefined ? undefined : FAILURES[problem.reason]
  const address = shown === undefined || shown.url === BLANK ? '' : shown.url
  const missingBrowser = view.available === false
  const loading = busy || shown?.loading === true
  const noticeText = problem === undefined ? ''
    : problem.reason === 'BROWSER_UNAVAILABLE' && problem.message.trim() !== '' ? problem.message
      : copy === undefined ? t('error.other', { message: problem.message })
        : t(copy, { site: siteOf(refusedUrl) })
  const showSettingsButton = openSettings !== undefined && (problem?.reason === 'LOCAL_ONLY_BLOCKED' || problem?.reason === 'BROWSER_UNAVAILABLE')
  const [checking, setChecking] = useState(false)
  const checkAgain = useCallback((): void => {
    if (redetect === undefined || checking) return
    setChecking(true)
    void redetect().finally(() => { setChecking(false) })
  }, [redetect, checking])

  const startCopy = t(busy ? 'starting' : missingBrowser ? 'unavailable' : 'start')
  return (
    <div className={css.root}>
      {view.tabs.length > 0 && <div className={css.tabs}>
        {view.tabs.map((tab) => {
          const title = tab.title === '' || tab.title === BLANK ? t('untitled') : tab.title
          return <div key={tab.id} className={[css.tab, tab.id === shownId ? css.current : ''].join(' ')}>
            <button type="button" className={css.tabTitle} aria-pressed={tab.id === shownId} title={title}
              onClick={() => { setPicked({ id: tab.id, instead: view.current }) }}>{title}</button>
            <button type="button" className={css.tabClose} aria-label={t('closeTab', { title })} title={t('closeTab', { title })}
              onClick={() => { void run(close(tab.id)) }}><IconCloseOutlineRegular size={12} /></button>
          </div>
        })}
        <button type="button" className={css.tool} aria-label={t('newTab')} title={t('newTab')} disabled={busy}
          onClick={() => { setPicked(undefined); void run(open()) }}><IconPlusOutlineRegular size={14} /></button>
        {view.running && <button type="button" className={css.tool} aria-label={t('stop')} title={t('stop')} disabled={busy}
          onClick={() => { setPicked(undefined); void run(stop()) }}><IconStopFillRegular size={12} /></button>}
      </div>}
      <form className={css.toolbar} onSubmit={submit}>
        <button type="button" className={css.tool} aria-label={t('back')} title={t('back')} disabled={shownId === undefined || busy}
          onClick={() => { if (shownId !== undefined) void run(history(shownId, 'back')) }}><IconChevronLeftOutlineRegular /></button>
        <button type="button" className={css.tool} aria-label={t('forward')} title={t('forward')} disabled={shownId === undefined || busy}
          onClick={() => { if (shownId !== undefined) void run(history(shownId, 'forward')) }}><IconChevronRightOutlineRegular /></button>
        <Tooltip label={t('reload')} shortcutKeys={seat.refreshShortcut?.keys} side="bottom" delayMs={500}>
          <button type="button" className={css.tool} aria-label={t('reload')} aria-keyshortcuts={seat.refreshShortcut?.aria}
            disabled={shownId === undefined || busy} onClick={reload}><IconRefreshOutlineRegular /></button>
        </Tooltip>
        <input className={css.address} value={draft ?? address} aria-label={t('address')} placeholder={t('address')} spellCheck={false}
          onChange={(event) => { setDraft(event.currentTarget.value) }}
          onKeyDown={(event) => { if (event.key === 'Escape') setDraft(undefined) }} />
        <Tooltip label={t('pick')} side="bottom" delayMs={500}>
          <button ref={pickButton} type="button" className={css.tool} aria-label={t('pick')} aria-pressed={picking !== undefined}
            disabled={shownId === undefined || address === ''}
            onClick={() => { setPickResult(''); setPickingIn(picking === undefined ? shownId : undefined) }}><IconCursorOutlineRegular size={14} /></button>
        </Tooltip>
        <button type="button" className={css.tool} aria-label={t('fit')} title={t('fit')} disabled={shownId === undefined || busy}
          onClick={fit}><IconFullscreenOutlineRegular size={14} /></button>
        {view.running && view.tabs.length === 0 && <button type="button" className={css.tool} aria-label={t('stop')} title={t('stop')} disabled={busy}
          onClick={() => { setPicked(undefined); void run(stop()) }}><IconStopFillRegular size={12} /></button>}
      </form>
      {problem !== undefined && <div className={css.notice} role="alert">
        <span className={css.noticeText}>{noticeText}</span>
        {refused?.code === 'NEEDS_REQUEST_ACCESS' && <Button size="sm" variant="outline" disabled={busy} className={css.ask} onClick={askRefused}>{t('ask')}</Button>}
        {showSettingsButton && <Button size="sm" variant="outline" className={css.ask} onClick={openSettings}>{t('openSettings')}</Button>}
      </div>}
      <div className={css.status} role="status">{picking === undefined ? pickResult : t('pick.hint')}</div>
      <div ref={area} className={css.content} aria-busy={loading}>
        {loading && <div className={css.progress} role="progressbar" aria-label={t('loading')} />}
        {shown === undefined && <div className={css.start}>
          <p>{startCopy}</p>
          {missingBrowser ? <div className={css.startActions}>
            {openSettings !== undefined && <Button size="sm" variant="outline" onClick={openSettings}>{t('openSettings')}</Button>}
            {redetect !== undefined && <Button size="sm" variant="outline" disabled={checking} onClick={checkAgain}>
              {t('settings.redetect')}
            </Button>}
          </div> : <p>{t('shared')}</p>}
        </div>}
        {shown !== undefined && (
          <PageView key={pageAddress(shown.id)} tab={shown} address={pageAddress(shown.id)} onReload={reload} picking={picking} t={t} />
        )}
      </div>
    </div>
  )
}
