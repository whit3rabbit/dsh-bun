/** Which sites the browser may open and which addresses its pages may reach. @module */

import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { isPublicAddress } from '@deepseek-ai/dsh-public-address'
import { BrowserError, type BrowserErrorCode } from './error.ts'

/** Live settings the policy reads on every decision. */
export interface SitePolicySettings {
  /** Refuse everything that is not on this computer. */
  readonly localOnly: boolean
  /** Open sites on this computer without asking. */
  readonly allowLoopbackWithoutPrompt: boolean
  /** Origins the user always allows. */
  readonly allowedOrigins: readonly string[]
  /** Origins, host names, or `*.` host patterns the user always refuses. */
  readonly blockedOrigins: readonly string[]
}

/** Where the harness itself listens. No page may reach it. */
export interface OwnListener {
  /** Listening port, or undefined when no web server runs. */
  readonly port: number | undefined
  /** Host names that lead to the harness through another server. */
  readonly hosts: readonly string[]
}

/** Why something was refused. */
export interface Refusal {
  readonly code: BrowserErrorCode
  readonly message: string
}

const MAX_URL_LENGTH = 16_384

const LOOPBACK = new BlockList()
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4')
LOOPBACK.addSubnet('0.0.0.0', 8, 'ipv4')
LOOPBACK.addAddress('::1', 'ipv6')
LOOPBACK.addAddress('::', 'ipv6')

/**
 * Whether an address leads to this computer's loopback interface. Connecting to the unspecified address does too.
 * @param address - an IP address.
 * @returns false for any other address, and for a value that is not an address.
 */
export function isLoopbackAddress(address: string): boolean {
  const family = isIP(address)
  return family !== 0 && LOOPBACK.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

/**
 * Whether a host name always means this computer.
 * @param host - host name without brackets.
 * @returns true for `localhost`, names under it, and loopback addresses.
 */
export function isLoopbackHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/u, '')
  return name === 'localhost' || name.endsWith('.localhost') || isLoopbackAddress(name)
}

/**
 * Parse an address the agent or user wants to open.
 * @param input - absolute HTTP(S) URL.
 * @returns the parsed URL.
 * @throws {BrowserError} `NOT_A_URL` or `CREDENTIALS_FORBIDDEN`.
 */
export function parseSiteUrl(input: string): URL {
  const url = input.length <= MAX_URL_LENGTH && URL.canParse(input) ? new URL(input) : undefined
  if (url === undefined || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new BrowserError('Give a complete address that starts with http:// or https://', 'NOT_A_URL')
  }
  if (url.username !== '' || url.password !== '') {
    throw new BrowserError('The address contains a user name or password. Remove it and let the user sign in on the page.', 'CREDENTIALS_FORBIDDEN')
  }
  return url
}

/** The host name of a URL or authority, without IPv6 brackets. */
function bareHost(host: string): string {
  return host.replace(/^\[|\]$/gu, '').toLowerCase()
}

function effectivePort(url: URL): number {
  if (url.port !== '') return Number(url.port)
  return url.protocol === 'https:' ? 443 : 80
}

/** Whether the host itself, without a lookup, names a non-public address. */
function isLocalLiteral(host: string): boolean {
  return isLoopbackHost(host) || (isIP(host) !== 0 && !isPublicAddress(host))
}

/** Loopback names are aliases of one another, so a grant for one covers the same port of all. */
function endpointKey(host: string, port: number): string {
  return `${isLoopbackHost(host) ? 'loopback' : host}:${port}`
}

/** Site decisions of one browser. Grants last as long as the browser's Session. */
export class SitePolicy {
  private readonly sessionOrigins = new Set<string>()
  private readonly endpoints = new Set<string>()
  private publicOpen = false

  /**
   * @param settings - reads the current settings.
   * @param own - reads where the harness listens now.
   * @param interfaces - addresses of this computer; replaced only by tests.
   */
  constructor(
    private readonly settings: () => SitePolicySettings,
    private readonly own: () => OwnListener,
    private readonly interfaces: () => readonly string[] = localAddresses,
  ) {}

  /**
   * Decide whether a tab may move to a site.
   * @param url - destination of the main page.
   * @param fromPublicPage - a page on another host started the move. Such a page may not use the automatic permission
   *   for this computer, or any public site could send requests to local services.
   * @returns the refusal, or undefined when permitted.
   */
  admitNavigation(url: URL, fromPublicPage = false): Refusal | undefined {
    const host = bareHost(url.hostname)
    const port = effectivePort(url)
    const refusal = this.refuseAlways(host, port, url.origin)
    if (refusal !== undefined) return refusal
    const loopback = isLoopbackHost(host)
    const settings = this.settings()
    const allowed = this.sessionOrigins.has(url.origin)
      || settings.allowedOrigins.includes(url.origin)
      || (loopback && settings.allowLoopbackWithoutPrompt && !fromPublicPage)
    if (!allowed) {
      return { code: 'NEEDS_REQUEST_ACCESS', message: `The user has not allowed ${url.origin}. Call browser_request_access for it, then try again.` }
    }
    // A name is not recorded: it may resolve to a local address later, which the user has not allowed.
    if (isLocalLiteral(host)) this.endpoints.add(endpointKey(host, port))
    else this.publicOpen = true
    return undefined
  }

  /**
   * Refusals that no grant can lift, checked before asking the user.
   * @param url - site under consideration.
   * @returns the refusal, or undefined when the user may be asked.
   */
  refuseSite(url: URL): Refusal | undefined {
    return this.refuseAlways(bareHost(url.hostname), effectivePort(url), url.origin)
  }

  /**
   * Allow a site until this Session's browser policy ends.
   * @param origin - origin the user allowed.
   * @param local - the user was told that the name leads to this computer or its network, and allowed that.
   */
  grantSession(origin: string, local: boolean): void {
    this.sessionOrigins.add(origin)
    const url = new URL(origin)
    const host = bareHost(url.hostname)
    if (local || isLocalLiteral(host)) this.endpoints.add(endpointKey(host, effectivePort(url)))
  }

  /**
   * Decide whether a request's host name may be looked up. A lookup by itself can carry data to whoever runs the
   * name's domain, so a name that could not be admitted anyway is refused before it.
   * @param host - requested host name or address, brackets allowed.
   * @param port - requested port.
   * @returns the refusal, or undefined when {@link checkAddress} decides.
   */
  checkName(host: string, port: number): Refusal | undefined {
    const name = bareHost(host)
    const always = this.refuseAlways(name, port, undefined)
    if (always !== undefined) return always
    if (isIP(name) !== 0 || isLoopbackHost(name)) return undefined
    if (this.settings().localOnly) return LOCAL_ONLY_REFUSAL
    return this.publicOpen || this.endpoints.has(endpointKey(name, port)) ? undefined : NO_PUBLIC_SITE
  }

  /**
   * Decide whether any request of a page may connect. Called with every address the name resolved to, because the
   * caller connects to one of them.
   * @param host - requested host name or address, brackets allowed.
   * @param port - requested port.
   * @param addresses - resolved addresses; never empty.
   * @returns the refusal, or undefined when every address may be used.
   */
  checkAddress(host: string, port: number, addresses: readonly string[]): Refusal | undefined {
    const name = bareHost(host)
    const always = this.refuseAlways(name, port, undefined)
    if (always !== undefined) return always
    if (port === this.own().port && addresses.some(address => isLoopbackAddress(address) || this.isInterface(address))) return OWN_REFUSAL
    const settings = this.settings()
    if (settings.localOnly && !addresses.every(isLoopbackAddress)) return LOCAL_ONLY_REFUSAL
    if (addresses.every(isPublicAddress)) {
      return this.publicOpen ? undefined : NO_PUBLIC_SITE
    }
    // An always-allowed name is not enough here: the saved entry does not say that the user accepted a local address.
    if (this.endpoints.has(endpointKey(name, port))) return undefined
    if (isLocalLiteral(name) && settings.allowedOrigins.some((origin) => {
      const url = URL.canParse(origin) ? new URL(origin) : undefined
      return url !== undefined && endpointKey(bareHost(url.hostname), effectivePort(url)) === endpointKey(name, port)
    })) return undefined
    return { code: 'NEEDS_REQUEST_ACCESS', message: `${host}:${port} is on this computer or its network and has not been allowed.` }
  }

  /** Compared through a BlockList, which also matches the IPv6 form of an IPv4 address. */
  private isInterface(address: string): boolean {
    const family = isIP(address)
    if (family === 0) return false
    const own = new BlockList()
    for (const entry of this.interfaces()) own.addAddress(entry, isIP(entry) === 4 ? 'ipv4' : 'ipv6')
    return own.check(address, family === 4 ? 'ipv4' : 'ipv6')
  }

  private refuseAlways(host: string, port: number, origin: string | undefined): Refusal | undefined {
    const own = this.own()
    const local = port === own.port && (isLoopbackHost(host) || this.isInterface(host))
    if (local || own.hosts.some(entry => entryHost(entry) === host)) return OWN_REFUSAL
    const settings = this.settings()
    if (settings.blockedOrigins.some(pattern => matchesBlocked(pattern, host, port, origin))) {
      return { code: 'ORIGIN_BLOCKED', message: `${origin ?? host} is on the user's block list.` }
    }
    if (settings.localOnly && origin !== undefined && !isLoopbackHost(host)) return LOCAL_ONLY_REFUSAL
    return undefined
  }
}

const OWN_REFUSAL: Refusal = { code: 'DSH_ORIGIN_BLOCKED', message: 'This address belongs to the application running the agent and cannot be opened.' }

const NO_PUBLIC_SITE: Refusal = { code: 'NEEDS_REQUEST_ACCESS', message: 'No public site has been allowed yet.' }

const LOCAL_ONLY_REFUSAL: Refusal = {
  code: 'LOCAL_ONLY_BLOCKED',
  message: 'The browser is limited to sites on this computer. The user can turn off "Local only" in the browser settings.',
}

function matchesBlocked(pattern: string, host: string, port: number, origin: string | undefined): boolean {
  const entry = pattern.trim().toLowerCase()
  if (entry.startsWith('*.')) return host.endsWith(entry.slice(1))
  if (!entry.includes('://')) {
    const name = entryHost(entry)
    const typedPort = URL.canParse(`http://${entry}`) ? /:(\d+)$/u.exec(entry)?.[1] : undefined
    if (typedPort !== undefined && isLocalLiteral(name)) return endpointKey(name, Number(typedPort)) === endpointKey(host, port)
    return name === host || (isLoopbackHost(name) && isLoopbackHost(host))
  }
  if (!URL.canParse(entry)) return false
  const blocked = new URL(entry)
  const name = bareHost(blocked.hostname)
  // Ports of a local address are different programs, and its names are aliases.
  if (isLocalLiteral(name)) return endpointKey(name, effectivePort(blocked)) === endpointKey(host, port)
  // Only a navigation knows its scheme. A page request to the same public host is refused on any port.
  return origin === undefined ? name === host : blocked.origin === origin
}

/** Host of a configured `host`, `host:port`, or address. The port is dropped, which refuses more rather than less. */
function entryHost(entry: string): string {
  const address = `http://${entry}`
  return bareHost(URL.canParse(address) ? new URL(address).hostname : entry)
}

function localAddresses(): readonly string[] {
  // Link-local entries can carry a zone id, which no URL and no resolved address does.
  return Object.values(networkInterfaces()).flatMap(entries => (entries ?? []).map(entry => entry.address.replace(/%.*$/u, '')))
}
