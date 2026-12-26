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

/** Addresses that control the agent: the harness, and the debugging port of a browser it is attached to. No page may reach them. */
export interface OwnListener {
  /** Listening ports on this computer. */
  readonly ports: readonly number[]
  /** Hosts, `host:port` pairs, or addresses that lead to the harness through another server. */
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

/** The host name of a URL or authority, without IPv6 brackets and without the final dot, which names the same host. */
function bareHost(host: string): string {
  return host.replace(/^\[|\]$/gu, '').replace(/\.$/u, '').toLowerCase()
}

/**
 * Port a URL connects to.
 * @param url - parsed URL.
 * @returns the port it names, or the default of its scheme.
 */
export function effectivePort(url: URL): number {
  if (url.port !== '') return Number(url.port)
  return url.protocol === 'https:' ? 443 : 80
}

/** Whether the host itself, without a lookup, names a non-public address. */
function isLocalLiteral(host: string): boolean {
  return isLoopbackHost(host) || (isIP(host) !== 0 && !isPublicAddress(host))
}

/**
 * Whether a name that cannot be looked up here must be taken for one on the user's network: a single label, or a suffix
 * reserved or commonly used for private networks.
 * @param host - host name without brackets.
 * @returns false for every other name, and for an address.
 */
export function isPrivateName(host: string): boolean {
  const name = bareHost(host)
  return isIP(name) === 0 && (!name.includes('.') || /\.(?:local|localdomain|lan|home|internal|intranet|private|corp|home\.arpa)$/u.test(name))
}

/** Loopback names are aliases of one another, so a grant for one covers the same port of all. */
function endpointKey(host: string, port: number): string {
  return `${isLoopbackHost(host) ? 'loopback' : host}:${port}`
}

/** Site decisions of one browser. Grants last as long as the browser's Session. */
export class SitePolicy {
  private readonly sessionOrigins = new Set<string>()
  private readonly refusedOrigins = new Set<string>()
  /** Local addresses the user allowed. Every page may connect to them. */
  private readonly endpoints = new Set<string>()
  /** Addresses of this computer that opened without a question. Only pages of this computer may connect to them. */
  private readonly automatic = new Set<string>()
  /** Names a tab may open. Whether one is a public site is known only once it is resolved. */
  private readonly names = new Set<string>()
  private publicOpen = false
  /** Something from a host other than this computer was admitted, so a page may run its scripts. */
  private outsideOpen = false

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
    const settings = this.settings()
    const endpoint = endpointKey(host, port)
    if (this.sessionOrigins.has(url.origin) || settings.allowedOrigins.includes(url.origin)) {
      // A name is not recorded as local: it may resolve to a local address later, which the user has not allowed.
      if (isLocalLiteral(host)) this.endpoints.add(endpoint)
      else this.names.add(endpoint)
      return undefined
    }
    if (isLoopbackHost(host) && settings.allowLoopbackWithoutPrompt && !fromPublicPage && (!this.outsideOpen || showsInitiator(url))) {
      this.automatic.add(endpoint)
      return undefined
    }
    return this.refusedOrigins.has(url.origin) ? refusedByUser(url.origin)
      : { code: 'NEEDS_REQUEST_ACCESS', message: `The user has not allowed ${url.origin}. Call browser_request_access for it, then try again.` }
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
    this.refusedOrigins.delete(origin)
    this.sessionOrigins.add(origin)
    const url = new URL(origin)
    const host = bareHost(url.hostname)
    const endpoint = endpointKey(host, effectivePort(url))
    if (local || isLocalLiteral(host)) this.endpoints.add(endpoint)
    // The user now allowed the name as a public site.
    else this.endpoints.delete(endpoint)
  }

  /**
   * Remember until this Session's browser policy ends that the user refused a site, so that the agent cannot ask again.
   * @param origin - origin the user refused.
   */
  refuseSession(origin: string): void {
    this.refusedOrigins.add(origin)
  }

  /**
   * Tell whether the user refused a site for the Session.
   * @param origin - origin under consideration.
   * @returns the refusal, or undefined when the agent may ask for it.
   */
  refusedSession(origin: string): Refusal | undefined {
    return this.refusedOrigins.has(origin) ? refusedByUser(origin) : undefined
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
    const endpoint = endpointKey(name, port)
    return this.publicOpen || this.endpoints.has(endpoint) || this.names.has(endpoint) ? undefined : NO_PUBLIC_SITE
  }

  /**
   * Decide whether any request of a page may connect. Called with every address the name resolved to, because the
   * caller connects to one of them.
   * @param host - requested host name or address, brackets allowed.
   * @param port - requested port.
   * @param addresses - resolved addresses; empty when only the user's outbound proxy can resolve the name.
   * @param fromThisComputer - a page on this computer, or the caller itself, is known to have started the request.
   * @returns the refusal, or undefined when every address may be used.
   */
  checkAddress(host: string, port: number, addresses: readonly string[], fromThisComputer = false): Refusal | undefined {
    const refusal = this.judgeAddress(host, port, addresses, fromThisComputer)
    if (refusal === undefined && !isLoopbackHost(bareHost(host))) this.outsideOpen = true
    return refusal
  }

  private judgeAddress(
    host: string, port: number, addresses: readonly string[], fromThisComputer: boolean,
  ): Refusal | undefined {
    const name = bareHost(host)
    const always = this.refuseAlways(name, port, undefined)
    if (always !== undefined) return always
    if (addresses.some(address => this.isOwn(address, port))) return OWN_REFUSAL
    const settings = this.settings()
    const endpoint = endpointKey(name, port)
    if (settings.localOnly && (addresses.length === 0 || !addresses.every(isLoopbackAddress))) return LOCAL_ONLY_REFUSAL
    if (addresses.length === 0 ? !isPrivateName(name) : addresses.every(isPublicAddress)) {
      // A name the user allowed as a local address is no public site, wherever it leads now.
      if (this.names.has(endpoint) && !this.endpoints.has(endpoint)) this.publicOpen = true
      return this.publicOpen ? undefined : NO_PUBLIC_SITE
    }
    // An always-allowed name is not enough here: the saved entry does not say that the user accepted a local address.
    if (this.endpoints.has(endpoint)) return undefined
    if (this.automatic.has(endpoint) && (fromThisComputer || !this.outsideOpen)) return undefined
    if (isLocalLiteral(name) && settings.allowedOrigins.some((origin) => {
      const url = URL.canParse(origin) ? new URL(origin) : undefined
      return url !== undefined && endpointKey(bareHost(url.hostname), effectivePort(url)) === endpoint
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

  private isOwn(host: string, port: number): boolean {
    const own = this.own()
    return (own.ports.includes(port) && (isLoopbackHost(host) || this.isInterface(host)))
      || own.hosts.some(entry => leadsToHarness(entry, host, port))
  }

  private refuseAlways(host: string, port: number, origin: string | undefined): Refusal | undefined {
    if (this.isOwn(host, port)) return OWN_REFUSAL
    const settings = this.settings()
    if (settings.blockedOrigins.some(pattern => matchesBlocked(pattern, host, port, origin))) {
      return { code: 'ORIGIN_BLOCKED', message: `${origin ?? host} is on the user's block list.` }
    }
    if (settings.localOnly && origin !== undefined && !isLoopbackHost(host)) return LOCAL_ONLY_REFUSAL
    return undefined
  }
}

const OWN_REFUSAL: Refusal = {
  code: 'DSH_ORIGIN_BLOCKED', message: 'This address belongs to the application running the agent, or controls its browser, and cannot be opened.',
}

function refusedByUser(origin: string): Refusal {
  return {
    code: 'ACCESS_DENIED',
    message: `The user refused ${origin} for this Session. Only the user can open it now, in the browser panel or by adding it to the allowed sites.`,
  }
}

/**
 * Whether Chromium tells the server which site started a request to this URL. It does so without encryption, where the
 * address proxy can read it, and only for the names and addresses it trusts to be this computer.
 */
function showsInitiator(url: URL): boolean {
  return url.protocol === 'http:' && /^(?:(?:.+\.)?localhost\.?|127(?:\.\d+){3}|\[::1\])$/u.test(url.hostname)
}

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
  if (name !== host || origin === undefined) return name === host
  const opened = new URL(origin)
  return blocked.protocol === opened.protocol && effectivePort(blocked) === effectivePort(opened)
}

/**
 * Whether a configured harness address covers a host and port. Other ports of a local address are different programs,
 * such as the user's own development server. A public name is refused on every port.
 */
function leadsToHarness(entry: string, host: string, port: number): boolean {
  const withScheme = entry.includes('://')
  const address = withScheme ? entry : `http://${entry}`
  const url = URL.canParse(address) ? new URL(address) : undefined
  const name = bareHost(url?.hostname ?? entry)
  if (url === undefined || !isLocalLiteral(name)) return name === host
  if (withScheme || url.port !== '' || /:80$/u.test(entry)) return endpointKey(name, effectivePort(url)) === endpointKey(host, port)
  // No port was given. The harness's own port on this computer is known; another server in front of it uses a default one.
  return isLoopbackHost(name) ? isLoopbackHost(host) && (port === 80 || port === 443) : name === host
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
