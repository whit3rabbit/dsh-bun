/** Plugin configuration. @module */

import { isIP } from 'node:net'
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { isValidLocalEndpoint } from './attach.ts'

/** Configuration after defaults. Volatile fields change without a restart. */
export interface ResolvedConfig {
  /** Browser to start. The usual install locations are searched when it is empty. */
  executablePath: Volatile<string>
  /** Run without a window. */
  headless: Volatile<boolean>
  /** Debugging address of a running browser on this computer, used instead of starting one. One Session at a time can use it. */
  cdpEndpoint: Volatile<string>
  /** Turn off Chromium's own sandbox. Only for containers that already isolate the browser. */
  disableChromiumSandbox: boolean
  /** Refuse every site that is not on this computer. */
  localOnly: Volatile<boolean>
  /** Open sites on this computer without asking. */
  allowLoopbackWithoutPrompt: Volatile<boolean>
  /** Origins the agent may always open. */
  allowedOrigins: Volatile<string[]>
  /** Origins, host names, or `*.` patterns the agent may never open. */
  blockedOrigins: Volatile<string[]>
  /** Show web pages and documents in the sidebar when the agent writes them. */
  openWrittenPages: Volatile<boolean>
  /** More host names that lead to the harness, beside those given on its command line. */
  harnessHosts: string[]
  /** Width of a new tab's page area, in CSS pixels. */
  viewportWidth: number
  /** Height of a new tab's page area, in CSS pixels. */
  viewportHeight: number
  /** Most tabs one browser may have, popups included. */
  maxTabs: number
  /** Longest wait for a page before the tool returns what is there. */
  navigationTimeoutMs: number
  /** Deadline of one browser command, of startup, and of one connection. */
  operationTimeoutMs: number
  /** Time a closing browser gets before it is killed. */
  shutdownGraceMs: number
  /** How long a site request or a dialog of a page waits for the user. */
  approvalTimeoutMs: number
  /** Console messages kept per tab. */
  maxConsoleEntries: number
  /** Requests kept per tab. */
  maxNetworkEntries: number
  /** Longest text one tool call returns, in characters. */
  maxOutputChars: number
  /** Most bytes one call may give to a page. */
  maxUploadBytes: number
  /** JPEG quality of the live view, 1 to 100. */
  screencastQuality: number
}

const count = (fallback: number, max = 2 ** 31 - 1) => z.number().step(1).min(1).max(max).default(fallback)

/** Keep scheme and port when supplied so {@link leadsToHarness} can match exact local ports. */
const hostName = z.transform(z.string(), (value) => {
  const trimmed = value.trim()
  if (trimmed === '') {
    throw /* plain-error: load-time configuration check */ new Error(`browser-cdp: harnessHosts entry ${JSON.stringify(value)} is not a host name`)
  }
  if (trimmed.includes('://')) {
    if (!URL.canParse(trimmed)) {
      throw /* plain-error: load-time configuration check */ new Error(`browser-cdp: harnessHosts entry ${JSON.stringify(value)} is not a host name`)
    }
    const url = new URL(trimmed)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '') {
      throw /* plain-error: load-time configuration check */ new Error(`browser-cdp: harnessHosts entry ${JSON.stringify(value)} is not a host name`)
    }
    return url.origin
  }
  const address = `http://${trimmed}`
  if (!URL.canParse(address)) {
    throw /* plain-error: load-time configuration check */ new Error(`browser-cdp: harnessHosts entry ${JSON.stringify(value)} is not a host name`)
  }
  const url = new URL(address)
  const explicitPort = /:(\d+)$/u.exec(trimmed)?.[1]
  return explicitPort === undefined ? url.hostname : `${url.hostname}:${explicitPort}`
})

function unusable(field: string, value: string, wanted: string): Error {
  return /* plain-error: load-time configuration check */ new Error(`browser-cdp: ${field} entry ${JSON.stringify(value)} is not ${wanted}`)
}

/** Origin of a complete site address, or undefined when the text is anything else. */
function siteOrigin(text: string): string | undefined {
  if (!/^https?:\/\//iu.test(text) || !URL.canParse(text)) return undefined
  const url = new URL(text)
  const only = url.username === '' && url.password === '' && url.pathname === '/' && url.search === '' && url.hash === ''
  return only && !url.hostname.includes('*') ? url.origin : undefined
}

const allowedOrigin = z.transform(z.string(), (value) => {
  const origin = siteOrigin(value.trim())
  if (origin === undefined) throw unusable('allowedOrigins', value, 'a site address such as https://example.com')
  return origin
})

const blockedOrigin = z.transform(z.string(), (value) => {
  const entry = value.trim().toLowerCase()
  if (entry.includes('://')) {
    const origin = siteOrigin(entry)
    if (origin !== undefined) return origin
  } else {
    const pattern = entry.startsWith('*.')
    const host = pattern ? entry.slice(2) : entry
    if (!pattern && isIP(host) !== 0) return entry
    if (/^[^/?#@*\s]+$/u.test(host) && URL.canParse(`http://${host}`)) {
      const { hostname, port } = new URL(`http://${host}`)
      // A port stays as written: a pattern has none, and a URL drops port 80.
      if (pattern && port === '' && !/:\d+$/u.test(host)) return `*.${hostname.replace(/\.$/u, '')}`
      if (!pattern) return entry
    }
  }
  throw unusable('blockedOrigins', value, 'a site address, a host name, or a pattern such as *.example.com')
})

const debuggingEndpoint = z.transform(z.string(), (value) => {
  const trimmed = value.trim()
  if (trimmed === '') return ''
  if (!isValidLocalEndpoint(trimmed)) {
    throw unusable('cdpEndpoint', value, 'a local http:// or ws:// debugging address such as http://127.0.0.1:9222')
  }
  return trimmed
})

/** Loader validation and defaults. */
export const Config = z.object({
  executablePath: z.transform(z.string(), value => value.trim()).default('').volatile(),
  headless: z.boolean().default(true).volatile(),
  cdpEndpoint: debuggingEndpoint.default('').volatile(),
  disableChromiumSandbox: z.boolean().default(false),
  localOnly: z.boolean().default(true).volatile(),
  allowLoopbackWithoutPrompt: z.boolean().default(true).volatile(),
  allowedOrigins: z.array(allowedOrigin).default([]).volatile(),
  blockedOrigins: z.array(blockedOrigin).default([]).volatile(),
  openWrittenPages: z.boolean().default(false).volatile(),
  harnessHosts: z.array(hostName).default([]),
  viewportWidth: count(1_280, 3_840),
  viewportHeight: count(800, 2_160),
  maxTabs: count(8, 50),
  navigationTimeoutMs: count(30_000),
  operationTimeoutMs: count(30_000),
  shutdownGraceMs: count(5_000),
  approvalTimeoutMs: count(300_000),
  maxConsoleEntries: count(500, 10_000),
  maxNetworkEntries: count(500, 10_000),
  maxOutputChars: count(30_000, 1_000_000),
  maxUploadBytes: count(50 * 1_024 * 1_024),
  screencastQuality: count(70, 100),
})
