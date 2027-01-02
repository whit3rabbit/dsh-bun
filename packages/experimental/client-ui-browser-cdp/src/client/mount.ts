/** Remote contribution, sidebar panel, approval card, and settings of the built-in browser. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-approval/client'
import type {} from '@deepseek-ai/dsh-client-ui-browser-cdp/remote'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { GuideArtworkBrowser } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import { BrowserOpener, type BrowserOpenerInjected } from './BrowserOpener.tsx'
import { BrowserPanel } from './BrowserPanel.tsx'
import { BrowserSettings } from './BrowserSettings.tsx'
import { BrowserTitle } from './BrowserTitle.tsx'
import { elementQuote, elementSummary } from './element-quote.ts'
import type { BrowserFailure, BrowserInjected } from './face.ts'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'
import { pageAddress } from './page-connection.ts'
import { BrowserSettingsForm, type BrowserSettingsValue } from './settings-form.ts'
import { selectSiteApproval, SiteApproval } from './SiteApproval.tsx'
import { createBrowserSource } from './source.ts'

/** Services required before the Remote contribution mounts. */
export const inject = ['remote', 'slots', 'locale', 'sessions', 'uiSession', 'sidebarRight', 'sidebarRightTabs', 'configForms']

const NS = 'browserPanel'
const KIND = 'agent-browser'
const ID = '@deepseek-ai/dsh-client-ui-browser-cdp'

/** Loader entry whose settings the bundle's page on the Plugins page edits. */
const ENTRY = 'browser-cdp'
const BUNDLE = '@deepseek-ai/dsh-browser-bundle'

function failureOf(result: RemoteResult<unknown>): BrowserFailure | undefined {
  if (result.ok) return undefined
  const { error } = result
  return { reason: error.code === 'browserUi/failed' ? error.details.reason : error.code, message: error.message }
}

function registerPanel(ctx: Context): void {
  const remote = ctx.remote.browserUi
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'browser-ui: dictionaries')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: ID, kind: KIND, priority: 'builtin', title: () => t('title'),
    guide: [{ id: 'open', order: 31, title: () => t('title'), description: () => t('description'), icon: GuideArtworkBrowser }],
  }), 'browser-ui: tab type')

  const faces = new Map<SessionId, BrowserInjected & BrowserOpenerInjected>()
  const face = (sessionId: SessionId): BrowserInjected & BrowserOpenerInjected => {
    const known = faces.get(sessionId)
    if (known !== undefined) return known
    const browser = createBrowserSource({
      open: signal => remote.follow(sessionId, signal),
      subscribeReset: listener => ctx.on('connection/reset', listener),
      onIdle: () => { if (faces.get(sessionId) === created) faces.delete(sessionId) },
    })
    // The panel opens once for each browser that starts, so closing it lasts.
    let opened = false
    // The first state can name a page written before this window looked.
    let written: number | null | undefined = null
    const shown = new Set<string>()
    const showWritten = (page: { readonly id: number; readonly path: string } | undefined): void => {
      const fresh = written !== null && page !== undefined && page.id !== written
      written = page?.id
      // Later writes update the page in place, wherever the user has put it.
      if (!fresh || shown.has(page.path)) return
      shown.add(page.path)
      ctx.sidebarRight.openResourceIn(sessionId, fileAddressFor(sessionId, undefined, page.path))
    }
    const follow = (): void => {
      const { view } = browser.getSnapshot()
      if (view === null) return
      showWritten(view.written)
      if (view.tabs.length > 0 && !opened && !ctx.sidebarRight.tabsIn(sessionId).some(tab => tab.kind === KIND)) {
        ctx.sidebarRight.openTabIn(sessionId, KIND)
      }
      opened = view.tabs.length > 0 || (opened && view.running)
    }
    const created: BrowserInjected & BrowserOpenerInjected = {
      hooks: { browser },
      watchBrowser: () => browser.subscribe(follow),
      open: async () => failureOf(await remote.open(sessionId)),
      go: async (tabId, url) => failureOf(
        tabId === undefined ? await remote.openUrl(sessionId, url) : await remote.navigate(sessionId, tabId, url),
      ),
      history: async (tabId, action) => failureOf(await remote.history(sessionId, tabId, action)),
      close: async tabId => failureOf(await remote.closeTab(sessionId, tabId)),
      resize: async (tabId, width, height) => failureOf(await remote.resize(sessionId, tabId, width, height)),
      stop: async () => failureOf(await remote.stop(sessionId)),
      openSettings: () => { ctx.get('pluginNavigation')?.openBundle(BUNDLE) },
      redetect: async () => {
        const result = await remote.status(true)
        return result.ok ? result.value : undefined
      },
      describe: async (tabId, at) => {
        const result = await remote.describeElement(sessionId, tabId, at)
        return result.ok ? result.value ?? undefined : undefined
      },
      quote: (element, tab) => {
        const scope = ctx.sessions.scope(sessionId)
        const conversation = scope?.get('conversation')
        if (scope === undefined || conversation === undefined) return false
        const input = conversation.input.for(scope)
        if (!input.insertQuote(elementQuote(element, tab), elementSummary(element, tab))) return false
        input.focus()
        return true
      },
      pageAddress: tabId => pageAddress(sessionId, tabId),
    }
    faces.set(sessionId, created)
    return created
  }
  registerSettings(ctx)
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: ID, locale: NS, inject: face,
  }, BrowserPanel))
  ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: ID,
  }, BrowserTitle))
  ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions', id: 'agent-browser', inject: face,
  }, BrowserOpener))
}

function registerSettings(ctx: Context): void {
  const remote = ctx.remote.browserUi
  const form = new BrowserSettingsForm(ctx.configForms.get<BrowserSettingsValue>(ENTRY))
  ctx.effect(() => () => { form.dispose() }, 'browser-ui: settings form')
  const extras = {
    loadStatus: async (refresh?: boolean) => {
      const result = await remote.status(refresh)
      return result.ok ? result.value : undefined
    },
    testEndpoint: async (endpoint: string) => {
      const result = await remote.testEndpoint(endpoint)
      return result.ok ? result.value : { ok: false, error: result.error.message }
    },
  }
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: BUNDLE, locale: NS, inject: () => form.inject(extras),
  }, BrowserSettings))
}

/** Show the browser's site requests on the shared approval card. */
function registerApproval(ctx: Context): void {
  ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer',
    // Ahead of the generic question form, which would list the answers as plain options.
    priority: -1,
    select: ({ pendingInteraction }: ComposerChainProps) => selectSiteApproval(pendingInteraction),
    inject: (sessionId: SessionId) => ({
      keyedHooks: {
        questionCard: (key: string) => {
          const pending = ctx.uiSession.pendingInteractions.getSnapshot().get(sessionId)
          return pending?.kind === 'question' && pending.key === key ? pending : undefined
        },
      },
      resolveText: (text: { en: string; [locale: string]: string }) => ctx.locale.resolveText(text),
    }),
  }, SiteApproval))
}

/**
 * Mount the browser Remote, then the interface that calls it; the interface is withdrawn first.
 * @param ctx - client plugin lifetime.
 * @param contribution - generated Remote definitions.
 * @returns the disposer.
 */
export async function mountBrowserUi(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  registerApproval(ctx)
  const unmountRemote = await ctx.remote.$mount(contribution)
  const panel = ctx.inject(['remote:browserUi', ...inject.slice(1)], registerPanel)
  try {
    await panel
  } catch (error) {
    await panel.dispose()
    await unmountRemote()
    throw error
  }
  return async () => {
    await panel.dispose()
    await unmountRemote()
  }
}
