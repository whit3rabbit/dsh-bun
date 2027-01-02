/** Browser tools the model calls. @module */

import { basename } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { admitEncodedImages, type AttachmentId, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { FileSystem } from '@deepseek-ai/dsh-fs'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { ResolvedConfig } from './config.ts'
import { BrowserError, markPageText } from './error.ts'
import type { PageElement, PageTarget } from './page.ts'
import { parseSiteUrl } from './policy.ts'
import type { AgentBrowser, BrowserSessions, ShownImage } from './sessions.ts'
import type { BrowserTabs, NavigationMilestone, Tab, TabInfo } from './tabs.ts'

const MILESTONES = { commit: 'commit', domcontentloaded: 'DOMContentLoaded', load: 'load' } as const satisfies Record<string, NavigationMilestone>

const MODIFIER_NAMES = ['alt', 'ctrl', 'meta', 'shift'] as const

const IMAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], required: true },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
  },
} as const

/** Every tool returns the same fields, so a program can read any of them alike. */
const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    /** What happened, in the tool's own words. */
    summary: { type: 'string', required: true },
    /** Text the page controls. */
    page: { type: 'string' },
    image: IMAGE_SCHEMA,
  },
} as const

interface ToolValue {
  summary: string
  page?: string
  image?: { attachmentId: string; mediaType: ImageAttachmentRef['mediaType']; bytes: number; width: number; height: number }
}

function render(value: ToolValue): ContentBlock[] {
  const text = value.page === undefined ? value.summary : `${value.summary}\n${markPageText(value.page)}`
  const { image } = value
  return [
    { type: 'text', text },
    ...image === undefined ? [] : [{ type: 'image' as const, attachment: { ...image, attachmentId: brandString<AttachmentId>(image.attachmentId) } }],
  ]
}

const OUTPUT = { schema: OUTPUT_SCHEMA, render: (_args: unknown, value: ToolValue): ContentBlock[] => render(value) }

const MAX_STEPS = 20
const MAX_FILES = 20

const TAB_ID = { type: 'string', required: true, description: 'Tab id from browser_tabs or browser_navigate.' } as const

/** What the tools need from the plugin. */
export interface BrowserToolOptions {
  readonly sessions: BrowserSessions
  readonly config: ResolvedConfig
}

/**
 * Register the browser tools.
 * @param ctx - context providing the tool registry.
 * @param options - browsers, configuration, and approval.
 */
export function registerBrowserTools(ctx: Context, options: BrowserToolOptions): void {
  const { sessions, config } = options
  /** Every tool a batch can run. */
  const steps = new Map<string, ToolDefinition>()
  const register = (tool: ToolDefinition): void => {
    steps.set(tool.name, tool)
    ctx.tools.register(tool)
  }
  /** Images shown before a running batch, whose coordinates the model wrote while it saw those. */
  const beforeBatch = new WeakMap<ToolRunContext, Map<Tab, ShownImage | undefined>>()
  const lastImage = (exec: ToolRunContext, { images }: AgentBrowser, tab: Tab): ShownImage | undefined => {
    const earlier = beforeBatch.get(exec)
    return earlier?.has(tab) === true ? earlier.get(tab) : images.get(tab)
  }
  const replaceImage = (exec: ToolRunContext, { images }: AgentBrowser, tab: Tab, image?: ShownImage): void => {
    const earlier = beforeBatch.get(exec)
    if (earlier?.has(tab) === false) earlier.set(tab, images.get(tab))
    if (image === undefined) images.delete(tab)
    else images.set(tab, image)
  }
  const caller = (exec: ToolRunContext): Agent => {
    if (exec.agent === undefined) throw new ToolContextUnavailableError('Browser tools require an agent Session')
    return exec.agent
  }
  const use = <T>(exec: ToolRunContext, operation: (browser: AgentBrowser, signal: AbortSignal) => Promise<T>): Promise<T> =>
    sessions.run(caller(exec), exec.signal, async (browser, signal) => {
      const end = browser.tabs.begin(signal)
      try {
        return await operation(browser, signal)
      } finally {
        end()
      }
    })
  const onTab = <T>(exec: ToolRunContext, tabId: string, operation: (browser: AgentBrowser, tab: Tab, signal: AbortSignal) => Promise<T>) =>
    use(exec, (browser, signal) => {
      const tab = browser.tabs.get(tabId)
      browser.tabs.use(tab)
      return operation(browser, tab, signal)
    })
  const cap = (text: string, limit = config.maxOutputChars): string => {
    const most = Math.min(limit, config.maxOutputChars)
    return text.length <= most ? text : `${text.slice(0, most)}\n[${text.length - most} more characters were left out]`
  }
  const limited = (value: number | undefined, fallback: number, max: number, name: string): number => {
    if (value === undefined) return fallback
    if (!Number.isSafeInteger(value) || value < 1) throw new ToolArgsError([`${name} must be a positive integer`])
    return Math.min(value, max)
  }
  /** What an action led to: dialogs, a refused move, and the result, or where the page is now when there is none. */
  const after = (tabs: BrowserTabs, tab: Tab, did: string, result?: string): ToolValue => {
    const dialogs = tab.dialogs.splice(0)
    const refused = tabs.takeRefused(tab)
    const blocked = refused === undefined ? '' : ` The page then tried to open another site, which was refused (${refused.code}): ${refused.message}`
    return {
      summary: `${did}${blocked}`,
      // A long result is cut at its end, so the dialogs come before it.
      page: cap((result === undefined ? [tabLine(tab.info()), ...dialogs] : [...dialogs, result]).join('\n')),
    }
  }

  register(defineTool({
    name: 'browser_tabs',
    description: 'List, create, or close tabs of the built-in browser.',
    parameters: {
      action: { type: 'string', enum: ['list', 'create', 'close'], required: true },
      tabId: { type: 'string', description: 'Tab to close.' },
    },
    output: OUTPUT,
    presentCall: args => ({ card: 'generic', title: { list: 'List browser tabs', create: 'Open a browser tab', close: 'Close a browser tab' }[args.action] }),
    async execute(args, exec): Promise<ToolValue> {
      if (args.action === 'close' && args.tabId === undefined) throw new ToolArgsError(['tabId is required to close a tab'])
      return await use(exec, async ({ tabs }, signal) => {
        let summary = ''
        if (args.action === 'create') summary = `Opened tab ${(await tabs.create(signal)).id}. `
        if (args.action === 'close') {
          await tabs.close(args.tabId as string)
          summary = `Closed tab ${args.tabId}. `
        }
        await tabs.refreshTitles()
        const open = tabs.list()
        return { summary: `${summary}Open tabs: ${open.length}.`, ...open.length === 0 ? {} : { page: cap(open.map(tab => tabLine(tab)).join('\n')) } }
      })
    },
  }))

  register(defineTool({
    name: 'browser_navigate',
    description: 'Open an address in the built-in browser, or go back, forward, or reload. '
      + 'Without tabId an address opens in a new tab. Sites on this computer usually open directly; '
      + 'for others call browser_request_access first when this tool reports NEEDS_REQUEST_ACCESS.',
    parameters: {
      url: { type: 'string', required: true, description: 'Complete http(s) address, or "back", "forward", or "reload".' },
      tabId: { type: 'string', description: 'Required for back, forward, and reload.' },
      waitUntil: { type: 'string', enum: ['commit', 'domcontentloaded', 'load'], description: 'Default load.' },
    },
    output: OUTPUT,
    presentCall: args => ({ card: 'generic', title: `Browse ${args.url}`.slice(0, 200), kind: 'fetch' }),
    async execute(args, exec): Promise<ToolValue> {
      const until = MILESTONES[args.waitUntil ?? 'load']
      const { url } = args
      const historical = url === 'back' || url === 'forward' || url === 'reload'
      if (historical && args.tabId === undefined) throw new ToolArgsError([`tabId is required for ${url}`])
      if (!historical) {
        // Refused before a browser starts for it.
        const refusal = sessions.policy(caller(exec)).admitNavigation(parseSiteUrl(url))
        if (refusal !== undefined) throw new BrowserError(refusal.message, refusal.code)
      }
      return await use(exec, async ({ tabs }, signal) => {
        const tab = args.tabId === undefined ? await tabs.create(signal) : tabs.get(args.tabId)
        tabs.use(tab)
        try {
          if (historical) await tabs.history(tab, url, until, config.navigationTimeoutMs, signal)
          else await tabs.navigate(tab, url, until, config.navigationTimeoutMs, signal)
        } catch (error: unknown) {
          // A tab made for an address that did not open is of no use to the caller, who does not know its id.
          if (args.tabId === undefined) await tabs.close(tab.id).catch(() => {})
          throw error
        }
        return after(tabs, tab, tab.loading ? 'The page is still loading.' : 'The page is open.')
      })
    },
  }))

  register(defineTool({
    name: 'browser_request_access',
    description: 'Ask the user to allow a site in the built-in browser. Use it after a tool reports NEEDS_REQUEST_ACCESS, for the exact site you need.',
    parameters: {
      url: { type: 'string', required: true, description: 'Any address of the site.' },
      reason: { type: 'string', description: 'One short sentence for the user: what you need the site for.' },
    },
    output: OUTPUT,
    presentCall: args => ({ card: 'generic', title: `Request access to ${args.url}`.slice(0, 200) }),
    async execute(args, exec): Promise<ToolValue> {
      const origin = await sessions.requestAccess(caller(exec), args.url, { reason: args.reason, byUser: false }, exec.signal)
      return { summary: `${origin} is allowed. Open it with browser_navigate.` }
    },
  }))

  register(defineTool({
    name: 'browser_read_page',
    description: 'Read a page as a list of elements with refs such as [e12] for other browser tools. '
      + 'Refs stay valid until the page or the embedded frame they are in opens another document.',
    parameters: {
      tabId: TAB_ID,
      filter: { type: 'string', enum: ['interactive', 'all'], description: 'Only controls and links, or also text and structure. Default interactive.' },
      depth: { type: 'integer', description: 'Deepest level to include. Default 15.' },
      ref: { type: 'string', description: 'Read only inside this element.' },
    },
    output: OUTPUT,
    presentCall: () => ({ card: 'generic', title: 'Read browser page', kind: 'read' }),
    async execute(args, exec): Promise<ToolValue> {
      const depth = limited(args.depth, 15, 1_000, 'depth')
      return await onTab(exec, args.tabId, async ({ page }, tab, signal) => {
        const elements = await page.read(tab, { filter: args.filter ?? 'interactive', depth, ref: args.ref }, signal)
        return { summary: `Elements: ${elements.length}.`, page: cap([tabLine(tab.info()), ...elements.map(elementLine)].join('\n')) }
      })
    },
  }))

  register(defineTool({
    name: 'browser_find',
    description: 'Find elements on a page and get their refs.',
    parameters: {
      tabId: TAB_ID,
      query: { type: 'string', required: true },
      by: { type: 'string', enum: ['text', 'role', 'css'], description: 'Match visible text or value, accessibility role, or a CSS selector. Default text.' },
      limit: { type: 'integer', description: 'Default 20, at most 100.' },
    },
    output: OUTPUT,
    presentCall: args => ({ card: 'generic', title: `Find ${args.query} in browser page`.slice(0, 200), kind: 'search' }),
    async execute(args, exec): Promise<ToolValue> {
      if (args.query.trim() === '') throw new ToolArgsError(['query must not be empty'])
      const limit = limited(args.limit, 20, 100, 'limit')
      return await onTab(exec, args.tabId, async ({ page }, tab, signal) => {
        const elements = await page.find(tab, { query: args.query, by: args.by ?? 'text', limit }, signal)
        if (elements.length === 0) return { summary: 'No element matches.' }
        return { summary: `Matches: ${elements.length}${elements.length === limit ? ' (limit reached)' : ''}.`, page: cap(elements.map(foundLine).join('\n')) }
      })
    },
  }))

  register(defineTool({
    name: 'browser_get_page_text',
    description: 'Read the visible text of a page, without refs. Prefer it for articles and documentation.',
    parameters: { tabId: TAB_ID, maxChars: { type: 'integer', description: 'Longest text to return. Default 20000.' } },
    output: OUTPUT,
    presentCall: () => ({ card: 'generic', title: 'Read browser page text', kind: 'read' }),
    async execute(args, exec): Promise<ToolValue> {
      const limit = limited(args.maxChars, 20_000, config.maxOutputChars, 'maxChars')
      return await onTab(exec, args.tabId, async ({ page }, tab, signal) => {
        const text = await page.text(tab, signal)
        return { summary: text === '' ? 'The page has no visible text.' : 'Page text:', page: cap(`${tabLine(tab.info())}\n\n${text}`, limit) }
      })
    },
  }))

  register(defineTool({
    name: 'browser_form_input',
    description: 'Set a form field by ref: text, an option of a list, or true/false for a checkbox. Leave passwords and payment details to the user.',
    parameters: {
      tabId: TAB_ID,
      ref: { type: 'string', required: true },
      value: { type: 'string', required: true, description: 'Text, option value or label, or "true"/"false".' },
      submit: { type: 'boolean', description: 'Request form submission. The page may handle or cancel it.' },
    },
    output: OUTPUT,
    presentCall: args => ({ card: 'generic', title: args.submit === true ? 'Fill and submit browser form' : 'Fill browser form field', kind: 'edit' }),
    async execute(args, exec): Promise<ToolValue> {
      return await onTab(exec, args.tabId, async ({ page, tabs }, tab, signal) => {
        await page.fill(tab, args.ref, args.value, args.submit ?? false, signal)
        return after(tabs, tab, args.submit === true ? 'Set the value and requested form submission.' : 'Set the value.')
      })
    },
  }))

  register(defineTool({
    name: 'browser_computer',
    description: 'Use the mouse and keyboard on a page, or take a screenshot. Prefer refs over coordinates. '
      + 'Coordinates are pixels of the last screenshot of the tab, or CSS pixels when there is none.',
    parameters: {
      tabId: TAB_ID,
      action: {
        type: 'string', required: true,
        enum: ['screenshot', 'click', 'double_click', 'triple_click', 'right_click', 'hover', 'mousedown', 'mouseup', 'drag', 'type', 'key', 'scroll', 'wait'],
      },
      ref: { type: 'string', description: 'Element to act on, instead of coordinate.' },
      coordinate: { type: 'array', items: { type: 'number' }, description: '[x, y]. For drag, where to release. Both endpoints must be visible.' },
      startCoordinate: { type: 'array', items: { type: 'number' }, description: '[x, y] where a drag starts.' },
      text: { type: 'string', description: 'Text for type. Keys for key, such as "Enter", "Control+a", or "Tab Tab".' },
      scrollDirection: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'Default down.' },
      scrollAmount: { type: 'integer', description: 'Wheel steps. Default 3.' },
      modifiers: { type: 'array', items: { type: 'string', enum: MODIFIER_NAMES }, description: 'Keys held during a click.' },
      durationMs: { type: 'integer', description: 'For wait: 50 to 10000. Default 1000.' },
    },
    output: OUTPUT,
    presentCall: args => ({ card: 'generic', title: args.action === 'screenshot' ? 'Take browser screenshot' : `Browser ${args.action.replace('_', ' ')}` }),
    async execute(args, exec): Promise<ToolValue> {
      const agent = caller(exec)
      if (args.action === 'screenshot') {
        // Checked first, so nothing is captured that could not be shown.
        const show = await screenshotRoute(ctx, agent, exec.signal)
        return await onTab(exec, args.tabId, async (browser, tab, signal) => {
          const image = await show(await browser.page.screenshot(tab, signal), signal)
          replaceImage(exec, browser, tab, { width: image.width, height: image.height, viewport: tab.viewport })
          return { summary: `Screenshot of ${image.width}x${image.height} pixels. Coordinates refer to it.`, page: tabLine(tab.info()), image }
        })
      }
      return await onTab(exec, args.tabId, async (browser, tab, signal) => {
        const { page, tabs } = browser
        const point = (pair: readonly number[] | undefined, name: string): PageTarget => {
          const [x, y] = pair ?? []
          if (x === undefined || y === undefined || pair?.length !== 2) throw new ToolArgsError([`${name} must be [x, y]`])
          const image = lastImage(exec, browser, tab)
          if (image !== undefined && image.viewport !== tab.viewport) {
            throw new BrowserError('The size of the page changed after the last screenshot. Take a new one.', 'COORDINATE_OUT_OF_BOUNDS')
          }
          return image === undefined ? { x, y } : { x: x * tab.viewport.width / image.width, y: y * tab.viewport.height / image.height }
        }
        const target = (): PageTarget => args.ref === undefined ? point(args.coordinate, 'coordinate') : { ref: args.ref }
        const text = (): string => {
          if (args.text === undefined || args.text === '') throw new ToolArgsError([`text is required for ${args.action}`])
          return args.text
        }
        switch (args.action) {
          case 'type':
            await page.type(tab, text(), signal)
            break
          case 'key':
            await page.key(tab, text(), signal)
            break
          case 'scroll':
            await page.scroll(tab, args.scrollDirection ?? 'down', limited(args.scrollAmount, 3, 100, 'scrollAmount'),
              args.ref === undefined && args.coordinate === undefined ? undefined : target(), signal)
            break
          case 'wait':
            await sleep(Math.max(50, limited(args.durationMs, 1_000, 10_000, 'durationMs')), undefined, { signal })
            break
          case 'drag':
            await page.drag(tab, point(args.startCoordinate, 'startCoordinate'), target(), signal)
            break
          default:
            await page.point(tab, { action: args.action as Exclude<typeof args.action, 'screenshot'>, target: target(), modifiers: args.modifiers }, signal)
        }
        return after(tabs, tab, `Done: ${args.action}.`)
      })
    },
  }))

  register(defineTool({
    name: 'browser_wait_for',
    description: 'Wait until text or an element is visible on a page, or is gone. Prefer it over a wait of fixed length. It fails when the time is over.',
    parameters: {
      tabId: TAB_ID,
      text: { type: 'string', description: 'Visible text, in any case. Give this or css.' },
      css: { type: 'string', description: 'CSS selector. Give this or text.' },
      state: { type: 'string', enum: ['visible', 'gone'], description: 'Default visible.' },
      timeoutMs: { type: 'integer', description: 'Default 10000, at most 30000.' },
    },
    output: OUTPUT,
    presentCall: args => ({ card: 'generic', title: `Wait for ${args.text ?? args.css ?? 'browser page'}`.slice(0, 200) }),
    async execute(args, exec): Promise<ToolValue> {
      const { text = '', css = '', state = 'visible' } = args
      if ((text.trim() === '') === (css.trim() === '')) throw new ToolArgsError(['give either text or css'])
      const timeoutMs = limited(args.timeoutMs, 10_000, 30_000, 'timeoutMs')
      return await onTab(exec, args.tabId, async ({ page, tabs }, tab, signal) => {
        await page.waitFor(tab, { ...css.trim() === '' ? { query: text, by: 'text' } : { query: css, by: 'css' }, state, timeoutMs }, signal)
        await tabs.refreshTitles()
        return after(tabs, tab, state === 'visible' ? 'It is visible.' : 'It is gone.')
      })
    },
  }))

  register(defineTool({
    name: 'browser_resize',
    description: 'Change the page area of a tab, for example to test a phone layout.',
    parameters: { tabId: TAB_ID, width: { type: 'integer', required: true }, height: { type: 'integer', required: true } },
    output: OUTPUT,
    presentCall: args => ({ card: 'generic', title: `Resize browser page to ${args.width}x${args.height}` }),
    async execute(args, exec): Promise<ToolValue> {
      return await onTab(exec, args.tabId, async (browser, tab, signal) => {
        const { width, height } = await browser.page.resize(tab, args, signal)
        replaceImage(exec, browser, tab)
        return { summary: `The page area is ${width}x${height}. Take a new screenshot before using coordinates.` }
      })
    },
  }))

  register(defineTool({
    name: 'browser_javascript',
    description: 'Run JavaScript in a page and get the value of the last expression as JSON. `await` works at the top level. It runs in the page itself, not in its embedded frames.',
    parameters: { tabId: TAB_ID, code: { type: 'string', required: true }, timeoutMs: { type: 'integer', description: 'Default 10000, at most 30000.' } },
    output: OUTPUT,
    presentCall: args => ({ card: 'generic', title: 'Run JavaScript in browser page', kind: 'execute', rawInput: args.code }),
    async execute(args, exec): Promise<ToolValue> {
      const timeoutMs = limited(args.timeoutMs, 10_000, 30_000, 'timeoutMs')
      return await onTab(exec, args.tabId, async ({ page, tabs }, tab, signal) => {
        const result = await page.evaluate(tab, args.code, timeoutMs, signal)
        return after(tabs, tab, 'Result:', result)
      })
    },
  }))

  register(defineTool({
    name: 'browser_console',
    description: 'Read console messages and script errors of a tab, newest last.',
    parameters: {
      tabId: TAB_ID,
      level: { type: 'string', enum: ['all', 'log', 'info', 'warn', 'error', 'debug'], description: 'Default all.' },
      contains: { type: 'string', description: 'Only messages with this text.' },
      limit: { type: 'integer', description: 'Default 100.' },
      clear: { type: 'boolean', description: 'Forget the messages afterwards.' },
    },
    output: OUTPUT,
    presentCall: () => ({ card: 'generic', title: 'Read browser console', kind: 'read' }),
    async execute(args, exec): Promise<ToolValue> {
      const limit = limited(args.limit, 100, config.maxConsoleEntries, 'limit')
      return await onTab(exec, args.tabId, (_browser, tab) => {
        const { level = 'all', contains = '' } = args
        const found = tab.console.filter(entry => (level === 'all' || entry.level === level) && entry.text.includes(contains)).slice(-limit)
        if (args.clear === true) tab.console.length = 0
        return Promise.resolve(listing(found.map(entry => `[${entry.level}] ${entry.text}`), 'messages', cap))
      })
    },
  }))

  register(defineTool({
    name: 'browser_network',
    description: 'List requests a tab made, newest last, with their status or failure.',
    parameters: {
      tabId: TAB_ID,
      urlContains: { type: 'string' },
      method: { type: 'string' },
      status: { type: 'integer' },
      limit: { type: 'integer', description: 'Default 100.' },
      clear: { type: 'boolean', description: 'Forget the requests afterwards.' },
    },
    output: OUTPUT,
    presentCall: () => ({ card: 'generic', title: 'Read browser network requests', kind: 'read' }),
    async execute(args, exec): Promise<ToolValue> {
      const limit = limited(args.limit, 100, config.maxNetworkEntries, 'limit')
      return await onTab(exec, args.tabId, (_browser, tab) => {
        const { urlContains = '', method, status } = args
        const found = tab.network.filter(entry => entry.url.includes(urlContains)
          && (method === undefined || entry.method === method.toUpperCase())
          && (status === undefined || entry.status === status)).slice(-limit)
        if (args.clear === true) tab.network.length = 0
        return Promise.resolve(listing(
          found.map(entry => `${entry.method} ${entry.url} ${entry.type} ${entry.failure ?? entry.status ?? 'pending'}`), 'requests', cap))
      })
    },
  }))

  register(defineTool({
    name: 'browser_file_upload',
    description: 'Choose files from the working directory in a file field of a page. The page can read them at once, so use it only for files the user means for that site.',
    parameters: {
      tabId: TAB_ID,
      ref: { type: 'string', required: true, description: 'The file field.' },
      paths: { type: 'array', items: { type: 'string' }, required: true, description: 'Files inside the working directory, absolute or relative to it.' },
    },
    output: OUTPUT,
    presentCall: args => ({ card: 'generic', title: `Give ${args.paths.join(', ')} to browser page`.slice(0, 200), kind: 'edit' }),
    async execute(args, exec): Promise<ToolValue> {
      if (args.paths.length === 0 || args.paths.length > MAX_FILES) throw new ToolArgsError([`paths must name 1 to ${MAX_FILES} files`])
      const files = await workspaceFiles(ctx, caller(exec), args.paths, config.maxUploadBytes, exec.signal)
      return await onTab(exec, args.tabId, async ({ page, tabs, uploads }, tab, signal) => {
        const copies: string[] = []
        for (const { name, bytes } of files) copies.push(await uploads.add(name, bytes))
        await page.chooseFiles(tab, args.ref, copies, signal)
        return after(tabs, tab, `Files chosen: ${files.map(file => file.name).join(', ')}.`)
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'browser_batch',
    description: `Run up to ${MAX_STEPS} browser tool calls in order and stop at the first one that fails. Use it when no step depends on what an earlier one returns. `
      + 'Coordinates in every step refer to the last screenshot taken before the batch.',
    parameters: {
      steps: {
        type: 'array', required: true,
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            tool: { type: 'string', required: true, description: 'Name of a browser tool, except browser_batch.' },
            arguments: { type: 'object', additionalProperties: true, required: true, description: 'Arguments of that tool.' },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          steps: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: { ...OUTPUT_SCHEMA.properties, tool: { type: 'string', required: true } },
            },
          },
          /** The step that failed, which ended the batch. */
          failed: {
            type: 'object', additionalProperties: false,
            properties: { tool: { type: 'string', required: true }, code: { type: 'string', required: true }, message: { type: 'string', required: true } },
          },
        },
      },
      render: (args, value) => [
        ...value.steps.flatMap(({ tool, ...step }, index) => render({ ...step, summary: `${index === 0 ? '' : '\n'}Step ${index + 1}, ${tool}: ${step.summary}` })),
        ...value.failed === undefined ? [] : [{
          type: 'text' as const,
          text: `\nStep ${value.steps.length + 1} of ${args.steps.length}, ${value.failed.tool}, failed and ended the batch: [${value.failed.code}] ${value.failed.message}`,
        }],
      ],
    },
    presentCall: args => ({ card: 'generic', title: `Run ${args.steps.length} browser steps` }),
    async execute(args, exec) {
      const problems = args.steps.length === 0 || args.steps.length > MAX_STEPS ? [`steps must hold 1 to ${MAX_STEPS} calls`]
        : args.steps.flatMap(({ tool }, index) => steps.has(tool) ? [] : [`steps[${index}].tool: ${JSON.stringify(tool)} is not a browser tool a batch can run`])
      if (problems.length > 0) throw new ToolArgsError(problems)
      const done: (ToolValue & { tool: string })[] = []
      // The text limit covers the whole batch.
      let left = config.maxOutputChars
      beforeBatch.set(exec, new Map())
      try {
        for (const step of args.steps) {
          exec.signal.throwIfAborted()
          const value = await steps.get(step.tool)?.execute(step.arguments, exec) as ToolValue
          const { page } = value
          done.push({ ...value, tool: step.tool, ...page === undefined ? {} : { page: cap(page, left) } })
          left = Math.max(0, left - (page?.length ?? 0))
        }
        return { steps: done }
      } catch (error: unknown) {
        exec.signal.throwIfAborted()
        // Earlier steps took effect, so their results are returned with the failure instead of being lost to it.
        if (!(error instanceof HarnessError) || done.length === 0) throw error
        const { code, message } = error
        return { steps: done, failed: { tool: args.steps[done.length]?.tool ?? '', code, message } }
      } finally {
        beforeBatch.delete(exec)
      }
    },
  }))
}

function listing(lines: readonly string[], what: string, cap: (text: string) => string): ToolValue {
  return lines.length === 0 ? { summary: `No matching ${what}.` } : { summary: `Matching ${what}: ${lines.length}.`, page: cap(lines.join('\n')) }
}

function tabLine(tab: TabInfo): string {
  const notes = [...tab.loading ? ['loading'] : [], ...tab.status === undefined || tab.status < 400 ? [] : [`HTTP ${tab.status}`]]
  return `Tab ${tab.id}: ${JSON.stringify(tab.title)} ${tab.url}${notes.length === 0 ? '' : ` (${notes.join(', ')})`}`
}

function elementLine({ ref, role, name, state, depth }: PageElement): string {
  return `${'  '.repeat(Math.min(depth, 20))}${[role, ...name === '' ? [] : [JSON.stringify(name)], ...ref === undefined ? [] : [`[${ref}]`], ...state].join(' ')}`
}

/** A match stands alone, so it names the frame it is in. */
function foundLine(entry: PageElement): string {
  return elementLine({ ...entry, depth: 0, state: entry.frame === undefined ? entry.state : [...entry.state, `in frame ${entry.frame}`] })
}

/** Read files of the Session's working directory. Links are followed first, so one that leads out of it is refused. */
async function workspaceFiles(
  ctx: Context, agent: Agent, paths: readonly string[], maxBytes: number, signal: AbortSignal,
): Promise<{ name: string; bytes: Uint8Array }[]> {
  const fs: FileSystem | undefined = ctx.get('fs')
  const directory = ctx.get('workingDirectory')
  if (fs === undefined || directory === undefined) throw new ToolContextUnavailableError('Uploads need a filesystem and a working directory')
  const cwd = await directory.ensure(agent, signal)
  const root = await fs.resolve(cwd, { signal })
  const denied = (path: string, why: string) => new BrowserError(`${path} ${why}. No file was given to the page.`, 'FILE_UPLOAD_DENIED')
  const files: { name: string; bytes: Uint8Array }[] = []
  let left = maxBytes
  for (const path of paths) {
    const target = await fs.resolve(path, { cwd, signal })
    if (!fs.contains(root, target)) throw denied(path, 'is outside the working directory')
    const info = await fs.stat(target, signal)
    if (info?.type !== 'file') throw denied(path, info === undefined ? 'does not exist' : 'is not a regular file')
    if ((info.size ?? 0) > left) throw denied(path, `exceeds the limit of ${maxBytes} bytes for one call`)
    const bytes = await fs.readBytes(target, signal, left)
    left -= bytes.byteLength
    files.push({ name: basename(path.replaceAll('\\', '/')), bytes })
  }
  return files
}

/** Check that the Session's model accepts images, and return the step that stores one at the size the model gets. */
async function screenshotRoute(ctx: Context, agent: Agent, signal: AbortSignal) {
  const attachments = ctx.get('attachments')
  const llm = ctx.get('llm')
  const routed = agent.session.requestHeader()?.config
  const provider = routed?.provider ?? agent.options.provider
  const model = routed?.model ?? agent.options.model
  if (attachments === undefined || llm === undefined || provider === undefined || model === undefined) {
    throw new ToolContextUnavailableError('Browser screenshots need an attachment store and a model route')
  }
  const info = await llm.resolveModelInfo(provider, model, signal)
  if (info.inputModalities?.includes('image') !== true) {
    throw new BrowserError(`The model "${model}" does not accept images. Use browser_read_page instead.`, 'IMAGES_UNSUPPORTED')
  }
  return async (data: string, active: AbortSignal): Promise<NonNullable<ToolValue['image']>> => {
    const [stored] = await admitEncodedImages(attachments, [{ data, mediaType: 'image/png' }])
    let image = stored as ImageAttachmentRef
    const request = await attachments.readImageRequest(image, llm.imageRequestTarget(provider, model, image), active)
    if (request.width !== image.width || request.height !== image.height) {
      image = await attachments.saveImage({ data: request.data, mediaType: request.mediaType })
    }
    return { attachmentId: image.attachmentId, mediaType: image.mediaType, bytes: image.bytes, width: image.width, height: image.height }
  }
}
