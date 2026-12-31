/** Ask the user whether the agent may open a site, and remember the answer. @module */

import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { isPublicAddress } from '@deepseek-ai/dsh-public-address'
import type {} from '@deepseek-ai/dsh-settings'
import { UserQuestionError, type AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import type { AddressResolver } from './address-proxy.ts'
import { BrowserError } from './error.ts'
import { effectivePort, isLoopbackHost, isPrivateName, parseSiteUrl, type SitePolicy } from './policy.ts'
import { SITE_ACCESS_QUESTION } from './types.ts'

const ALLOW = 'Allow for this session'
const DENY = 'Deny'
const ALWAYS_ALLOW = 'Always allow'
const ALWAYS_DENY = 'Always deny'

const MAX_REASON = 300

/** One request for a site. */
export interface SiteAccessRequest {
  readonly agent: Agent
  readonly policy: SitePolicy
  readonly url: string
  /** The agent's own explanation. */
  readonly reason?: string | undefined
  /** The user opened the address, which lifts an earlier refusal for the Session. */
  readonly byUser: boolean
  readonly signal: AbortSignal
}

/** Where answers are kept and how long the user has. */
export interface SiteAccessOptions {
  readonly timeoutMs: number
  /** Loader entry that owns the saved lists; absent when nothing can be saved. */
  readonly entryId: string | undefined
  /** Name resolution; the system resolver unless a test replaces it. */
  readonly resolve?: AddressResolver | undefined
}

/**
 * Get permission for a site. A name that no page could look up yet is looked up only after the user allowed it, because
 * the lookup itself can carry data to whoever runs its domain. When the question said something else about where the name
 * leads than the lookup shows, the user is asked once more.
 * @param ctx - context with the question and settings services, when they exist.
 * @param options - deadline and storage.
 * @param request - site and requesting Agent.
 * @returns the permitted origin.
 * @throws {BrowserError} `ACCESS_DENIED` when the user refuses or nobody can answer, or the refusal no answer can lift.
 */
export async function requestSiteAccess(ctx: Context, options: SiteAccessOptions, request: SiteAccessRequest): Promise<string> {
  const { agent, policy, signal } = request
  const url = parseSiteUrl(request.url)
  const { origin } = url
  const refuse = (): void => {
    const refusal = policy.refuseSite(url)
    if (refusal !== undefined) throw new BrowserError(refusal.message, refusal.code)
  }
  refuse()
  const host = url.hostname.replace(/^\[|\]$/gu, '')
  const port = effectivePort(url)
  const literal = isIP(host) !== 0 || isLoopbackHost(host)
  const settings = ctx.get('settings')
  const writable = options.entryId !== undefined && settings?.writable === true
  const askUser = async (local: boolean, localAddresses: readonly string[], canRemember: boolean): Promise<string> => {
    const refusal = request.byUser ? undefined : policy.refusedSession(origin)
    if (refusal !== undefined) throw new BrowserError(refusal.message, refusal.code)
    const chosen = await ask(ctx, options.timeoutMs, { agent, signal, origin, reason: request.reason, canRemember, localAddresses, local })
    signal.throwIfAborted()
    // The lists can change while the question is open.
    refuse()
    if (chosen === ALLOW || chosen === ALWAYS_ALLOW) return chosen
    if (chosen === DENY || chosen === ALWAYS_DENY) policy.refuseSession(origin)
    if (chosen === ALWAYS_DENY) await remember(ctx, options.entryId, 'blockedOrigins', origin)
    throw denied(origin)
  }

  // A name that is not looked up yet may still turn out to be local, so nothing is saved before that is known.
  const unseen = !literal && policy.admitNavigation(url) !== undefined && policy.checkName(host, port) !== undefined
  const looksLocal = isPrivateName(host)
  let chosen = unseen ? await askUser(looksLocal, [], writable && !looksLocal) : undefined
  const addresses = await addressesOf(host, options.resolve ?? resolveSystem)
  signal.throwIfAborted()
  const local = addresses.length === 0 ? looksLocal : addresses.some(address => !isPublicAddress(address))
  const opens = () => policy.admitNavigation(url) === undefined && policy.checkAddress(host, port, addresses, true) === undefined
  if (chosen === undefined && opens()) return origin
  // A saved name does not record that it leads to a local address, so such a name is asked about in every Session.
  if (chosen === undefined || local !== looksLocal) {
    chosen = await askUser(local, literal ? [] : addresses.filter(address => !isPublicAddress(address)), writable && (literal || !local))
  }
  if (chosen === ALWAYS_ALLOW) await remember(ctx, options.entryId, 'allowedOrigins', origin)
  policy.grantSession(origin, local)
  return origin
}

/** Addresses of a host. The address proxy connects a loopback name without a lookup. */
async function addressesOf(host: string, resolve: AddressResolver): Promise<readonly string[]> {
  if (isIP(host) !== 0) return [host]
  return isLoopbackHost(host) ? ['127.0.0.1'] : await resolve(host)
}

function denied(origin: string): BrowserError {
  return new BrowserError(`The user did not allow ${origin}. Do not ask for it again unless the user brings it up.`, 'ACCESS_DENIED')
}

async function resolveSystem(host: string): Promise<readonly string[]> {
  try {
    return (await lookup(host, { all: true })).map(answer => answer.address)
  } catch (_unresolved) {
    // Behind an outbound proxy only that proxy knows the name. The address proxy still judges every connection.
    return []
  }
}

interface Question {
  readonly agent: Agent
  readonly signal: AbortSignal
  readonly origin: string
  readonly reason: string | undefined
  readonly canRemember: boolean
  readonly local: boolean
  readonly localAddresses: readonly string[]
}

async function ask(ctx: Context, timeoutMs: number, question: Question): Promise<string | undefined> {
  const { agent, signal, origin, canRemember, local, localAddresses } = question
  const questions = ctx.get('userQuestions')
  const unavailable = (why: string, cause?: unknown) => new BrowserError(
    `${why} The user can add ${origin} to the allowed sites in the browser settings.`, 'ACCESS_DENIED', { cause })
  if (questions === undefined) throw unavailable('Nobody can be asked for access here.')
  const at = localAddresses.length === 0 ? '' : ` (${localAddresses.slice(0, 3).join(', ')})`
  const reason = question.reason?.replace(/\s+/gu, ' ').trim().slice(0, MAX_REASON)
  const detail = {
    en: [
      local
        ? `This address is on your computer or its network${at}, not on the public internet. The agent can read, click, and type on this site, and once allowed, other pages in this browser can connect to it.`
        : 'The agent can read, click, and type on this site. Its pages can also load content from other public sites.',
      reason ? `The agent's reason: “${reason}”` : '',
    ].filter(Boolean).join(' '),
    zh: [
      local
        ? `此地址位于你的电脑或其所在网络${at}，不在公共互联网上。智能体可以在此网站上读取、点击和输入；允许后，此浏览器中的其他页面也可以连接到它。`
        : '智能体可以在此网站上读取、点击和输入。网站页面还可以从其他公共网站加载内容。',
      reason ? `智能体给出的理由：“${reason}”` : '',
    ].filter(Boolean).join(''),
  }
  const options = [{ label: ALLOW }, { label: DENY }, ...canRemember ? [{ label: ALWAYS_ALLOW }, { label: ALWAYS_DENY }] : []]
  let answer: AskUserQuestionAnswer
  try {
    answer = await questions.ask({ agent, signal, timeoutMs, questions: [{
      id: SITE_ACCESS_QUESTION, question: `Allow the agent to open ${origin}?`, detail: detail.en, options,
      intent: {
        kind: 'approval', approve: ALLOW, reject: DENY,
        ...canRemember ? { remember: { approve: ALWAYS_ALLOW, reject: ALWAYS_DENY } } : {},
        display: { question: { en: `Allow the agent to open ${origin}?`, zh: `允许智能体打开 ${origin}？` }, detail },
      },
    }] })
  } catch (error: unknown) {
    signal.throwIfAborted()
    if (!(error instanceof UserQuestionError)) throw error
    if (error.code === 'ASK_CANCELLED') throw denied(origin)
    if (error.code === 'ASK_TIMED_OUT') throw unavailable('The user did not answer in time.', error)
    if (error.code === 'DELEGATED_CALLER') throw unavailable('A delegated task cannot ask the user for access. Report this to the agent that started the task.', error)
    throw unavailable('The user could not be asked for access.', error)
  }
  const item = answer.answers.find(entry => entry.id === SITE_ACCESS_QUESTION)
  return item !== undefined && !item.custom?.trim() && item.selected.length === 1 ? item.selected[0] : undefined
}

/** Add an origin to a saved list, again when another edit came first. */
async function remember(ctx: Context, entryId: string | undefined, field: 'allowedOrigins' | 'blockedOrigins', origin: string): Promise<void> {
  const settings = ctx.get('settings')
  for (let attempt = 1; ; attempt++) {
    const form = settings?.describe().find(entry => entry.ns === entryId)
    if (settings === undefined || form === undefined) throw new BrowserError('The browser settings could not be saved. Nothing was allowed.', 'ACCESS_DENIED')
    const saved = (form.value as Record<string, unknown>)[field]
    const list = Array.isArray(saved) ? saved as string[] : []
    if (list.includes(origin)) return
    try {
      await settings.mutate(form.ns, [{ op: 'set', path: [field], value: [...list, origin] }], form.revision)
      return
    } catch (error: unknown) {
      if (attempt === 3 || !(error instanceof Error) || error.name !== 'SettingsConflictError') throw error
    }
  }
}
