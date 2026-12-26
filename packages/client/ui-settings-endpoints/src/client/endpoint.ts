/**
 * Endpoint drafts: which services the page offers, how a draft is checked, and
 * the settings edits a draft becomes. Everything here is a pure function over
 * plain data; the controller performs the Host calls.
 */

import type { LlmConfigurableProvider, LlmDiscoveredModel, SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** Row id of the pi-ai adapter, whose `providers` dictionary holds every endpoint. */
export const ENDPOINTS_NS = 'llm-pi-ai'

/** Row id holding the model that new sessions start with. */
export const DEFAULT_MODEL_NS = 'agent-default-model'

/** Settings namespace of the model shared by session titles and other small tasks. */
export const AUXILIARY_NS = 'auxiliary-model'

/** Services the adapter ships a model catalog for and this page lists even when no plugin offers them. */
export const HOSTED_SERVICES: Readonly<Record<string, string>> = { openai: 'OpenAI', anthropic: 'Anthropic' }

/** Protocols a self-declared endpoint may speak on this page. */
export const COMPATIBLE_APIS = ['openai-completions', 'openai-responses', 'anthropic-messages'] as const

/**
 * Context window written for a model whose endpoint reports none. The adapter's
 * own fallback is 1,000,000 tokens, which would keep a smaller model from being
 * compacted before its endpoint refuses the request.
 */
export const UNKNOWN_CONTEXT_WINDOW = 128_000

/** Reasoning levels written when a model is marked as reasoning, each sent under its own name. */
const REASONING_EFFORTS: Readonly<Record<string, string>> = { low: 'low', medium: 'medium', high: 'high' }

/**
 * What an endpoint connects to: a provider whose endpoint, protocol, and model
 * catalog the adapter ships, or an address the user declares.
 */
export type EndpointService =
  | {
    readonly kind: 'catalog'
    readonly provider: string
    /** Whether listing its models contacts the service, which then happens only when the user asks. */
    readonly live?: true
  }
  | {
    readonly kind: 'compatible'
    readonly api: string
    /** Offer that filled in the address, by id. */
    readonly offer?: string
  }

/** One named choice of the service list. */
export interface EndpointOffer {
  /** Provider id the offer is for, which a new endpoint takes when it is free. */
  readonly id: string
  readonly name: string
  readonly group: 'local' | 'gateway' | 'hosted'
  readonly service: EndpointService
  /** Whether an endpoint is already configured under this id. */
  readonly added: boolean
  /** Address to fill in; empty for a catalog service. */
  readonly baseURL: string
  readonly keyURL?: string | undefined
  readonly keyless?: boolean | undefined
  readonly label?: string | undefined
  readonly compat?: Readonly<Record<string, string | number | boolean>> | undefined
  readonly contextWindow?: number | undefined
}

/**
 * What a directory entry connects to.
 * @param entry - configurable provider.
 * @param api - protocol its stored profile names, if any.
 * @returns the service.
 */
export function serviceOf(entry: LlmConfigurableProvider, api?: string): EndpointService {
  // A shipped route whose protocol is overridden points at another service, so its address must stay visible.
  if (entry.declared === true || api !== undefined) return { kind: 'compatible', api: api ?? '' }
  return { kind: 'catalog', provider: entry.provider, ...entry.liveListing === true ? { live: true } : {} }
}

/**
 * The named choices of the service list.
 * @param directory - configurable providers.
 * @param saved - ids of saved endpoints.
 * @returns what plugins offer and the {@link HOSTED_SERVICES}, by name.
 */
export function offersOf(directory: readonly LlmConfigurableProvider[], saved: readonly string[]): EndpointOffer[] {
  return directory.flatMap((entry): EndpointOffer[] => {
    const { provider, offer } = entry
    const name = offer?.displayName ?? HOSTED_SERVICES[provider]
    if (name === undefined) return []
    const service: EndpointService = entry.declared === true
      ? { kind: 'compatible', api: offer?.api ?? '', offer: provider }
      : serviceOf(entry)
    return [{
      id: provider,
      name,
      group: offer?.group ?? 'hosted',
      service,
      // A provider configured in a row of its own is not under `providers`, where this page writes.
      added: saved.includes(provider) || entry.settingsNs !== ENDPOINTS_NS,
      baseURL: service.kind === 'compatible' ? offer?.baseURL ?? '' : '',
      keyURL: offer?.keyURL, keyless: offer?.keyless, label: offer?.label, compat: offer?.compat, contextWindow: offer?.contextWindow,
    }]
  }).sort((left, right) => left.name.localeCompare(right.name))
}

/** One stored model; fields this page does not edit are kept as they were. */
export interface EndpointModel {
  readonly id: string
  readonly name?: string
  readonly contextWindow?: number | undefined
  readonly maxTokens?: number | undefined
  readonly input?: string[]
  readonly reasoningEfforts?: false | Record<string, string | null>
  readonly [field: string]: JsonValue | undefined
}

/** The fields the form edits. */
export interface EndpointDraft {
  readonly service: EndpointService
  readonly name: string
  readonly baseURL: string
  /** Typed key; a stored key is never read into the draft. */
  readonly key: string
  readonly models: readonly EndpointModel[]
  /** Model to make the default on save; empty leaves the current default. */
  readonly defaultModel: string
}

/** A form requirement the draft does not meet. */
export type EndpointProblem =
  | 'baseUrlMissing' | 'baseUrlInvalid'
  | 'keyMissing' | 'keyInvalid'
  | 'modelsMissing' | 'limitInvalid' | 'defaultMissing'

/** Facts outside the draft that decide which fields are required. */
export interface EndpointRequirements {
  /** Whether an empty key field is accepted, because the saved endpoint keeps the sign-in it has. */
  readonly keyOptional: boolean
  /** Whether no usable default model exists, so the draft must name one. */
  readonly needsDefault: boolean
}

/** Printable ASCII without spaces: the rule of `normalizeApiKey` in `dsh-credentials`, which a client package cannot import. */
const LEGAL_KEY = /^[\x21-\x7E]+$/

/** A pasted `NAME=value` line; `==` is excluded because base64 padding may end a key. */
const ENV_LINE = /^[A-Z][A-Z0-9_]*=[^=]/

/**
 * Remove the parts of a pasted address that the client libraries add themselves.
 * @param api - protocol the endpoint speaks.
 * @param value - address as typed.
 * @returns the base address to store.
 */
export function normalizeBaseURL(api: string, value: string): string {
  const base = value.trim().replace(/\/+$/, '')
  // Anthropic's library appends `/v1/messages`; OpenAI's appends the operation to a base that includes `/v1`.
  return api === 'anthropic-messages'
    ? base.replace(/(?:\/v1)?\/messages$|\/v1$/, '')
    : base.replace(/\/(?:chat\/completions|responses|models)$/, '')
}

/** A count written out, optionally grouped by thousands. */
const PLAIN_COUNT = /^(?:\d+|\d{1,3}(?:[ ,_]\d{3})+)$/

/** A decimal with a K or M suffix. A comma is refused there, because `1,5M` and `1,500K` read it differently. */
const SCALED_COUNT = /^(\d+(?:\.\d+)?) ?([km])$/i

/**
 * Read a typed token count, such as `32768`, `32,768`, `128K`, or `1M`; K is
 * 1,000 and M is 1,000,000.
 * @param text - field text.
 * @returns the count; undefined when blank, and NaN when the text is not a positive whole count.
 */
export function parseTokens(text: string): number | undefined {
  const typed = text.trim()
  if (typed === '') return undefined
  const [, decimal, unit] = SCALED_COUNT.exec(typed) ?? []
  let count = Number.NaN
  // Rounding removes the binary error of a product such as 1.1 * 1,000,000.
  if (decimal !== undefined) count = Math.round(Number(decimal) * (unit?.toLowerCase() === 'm' ? 1_000_000 : 1_000))
  else if (PLAIN_COUNT.test(typed)) count = Number(typed.replace(/\D/g, ''))
  return count > 0 && Number.isSafeInteger(count) ? count : Number.NaN
}

/** Parse an http(s) address, or undefined when it is not one. */
function httpUrl(value: string): URL | undefined {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined
}

/**
 * The address's host, which names an endpoint the user did not name.
 * @param baseURL - address as typed.
 * @returns the host with its port, or an empty string for an unusable address.
 */
export function hostOf(baseURL: string): string {
  return httpUrl(baseURL.trim())?.host ?? ''
}

/**
 * Choose the permanent route id of a new endpoint. The id begins with a letter
 * because its credential reference is an environment-variable name.
 * @param name - endpoint name.
 * @param taken - ids already in use.
 * @returns a lowercase hyphenated id that is not in `taken`.
 */
export function routeIdFor(name: string, taken: readonly string[]): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const base = /^[a-z]/.test(slug) ? slug : ['endpoint', slug].filter(part => part !== '').join('-')
  let id = base
  for (let suffix = 2; taken.includes(id); suffix += 1) id = `${base}-${String(suffix)}`
  return id
}

/**
 * The credential reference an endpoint's key is stored under.
 * @param id - route id.
 * @returns the reference name, such as `MY_GATEWAY_API_KEY`.
 */
export function keyRefFor(id: string): string {
  return `${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
}

/** The spelling two listings of one model share: no vendor prefix, one separator, no case. */
function modelKey(id: string): string {
  return id.slice(id.lastIndexOf('/') + 1).toLowerCase().replaceAll('.', '-')
}

/**
 * Turn listed models into stored entries, filling limits the endpoint did not
 * report from the catalogs installed with the application.
 * @param listed - models the endpoint reported.
 * @param installed - models of the installed catalogs.
 * @param contextWindow - context window the service's offer states for a model of unreported size. It goes before the
 * catalogs, because a local server may load a model with less than the model supports.
 * @returns one entry per listed model, in listing order.
 */
export function describeModels(
  listed: readonly LlmDiscoveredModel[],
  installed: readonly LlmDiscoveredModel[],
  contextWindow?: number,
): EndpointModel[] {
  const known = new Map(installed.map(model => [modelKey(model.id), model]))
  return listed.map((model) => {
    const match = known.get(modelKey(model.id))
    const maxTokens = model.maxTokens ?? match?.maxTokens
    const input = model.inputModalities ?? match?.inputModalities
    return {
      id: model.id,
      ...model.name === undefined || model.name === model.id ? {} : { name: model.name },
      contextWindow: model.contextWindow ?? contextWindow ?? match?.contextWindow ?? UNKNOWN_CONTEXT_WINDOW,
      ...maxTokens === undefined ? {} : { maxTokens },
      ...input === undefined ? {} : { input: [...input] },
    }
  })
}

/**
 * Whether a model accepts images.
 * @param model - stored entry.
 * @returns true when its input types include images.
 */
export function acceptsImages(model: EndpointModel): boolean {
  return model.input?.includes('image') === true
}

/**
 * Set whether a model accepts images.
 * @param model - stored entry.
 * @param images - whether images are accepted.
 * @returns the changed entry.
 */
export function withImages(model: EndpointModel, images: boolean): EndpointModel {
  return { ...model, input: images ? ['text', 'image'] : ['text'] }
}

/**
 * Whether a model offers reasoning levels.
 * @param model - stored entry.
 * @returns true when it declares at least one level.
 */
export function reasons(model: EndpointModel): boolean {
  return typeof model.reasoningEfforts === 'object' && Object.keys(model.reasoningEfforts).length > 0
}

/**
 * Set whether a model offers reasoning levels.
 * @param model - stored entry.
 * @param reasoning - whether to offer low, medium, and high.
 * @returns the changed entry.
 */
export function withReasoning(model: EndpointModel, reasoning: boolean): EndpointModel {
  return { ...model, reasoningEfforts: reasoning ? { ...REASONING_EFFORTS } : false }
}

/**
 * Check a draft.
 * @param draft - the form's fields.
 * @param requirements - facts outside the draft.
 * @returns every unmet requirement, in form order.
 */
export function problemsOf(draft: EndpointDraft, requirements: EndpointRequirements): EndpointProblem[] {
  const problems: EndpointProblem[] = []
  const key = draft.key.trim()
  // A catalog service's own address may be left blank.
  if (draft.service.kind === 'compatible' && draft.baseURL.trim() === '') problems.push('baseUrlMissing')
  else if (draft.baseURL.trim() !== '' && httpUrl(draft.baseURL.trim()) === undefined) problems.push('baseUrlInvalid')
  if (key === '' && !requirements.keyOptional) problems.push('keyMissing')
  else if (key !== '' && (!LEGAL_KEY.test(key) || ENV_LINE.test(key) || /^(["'`]).*\1$/.test(key))) problems.push('keyInvalid')
  if (draft.service.kind === 'compatible' && draft.models.length === 0) problems.push('modelsMissing')
  if (draft.models.some(model => Number.isNaN(model.contextWindow) || Number.isNaN(model.maxTokens))) problems.push('limitInvalid')
  if (requirements.needsDefault && draft.defaultModel === '') problems.push('defaultMissing')
  return problems
}

/** A stored model without the fields the form left undefined. */
function storedModel(service: EndpointService, model: EndpointModel, contextWindow: number): JsonValue {
  // A shipped model inherits its limits; nothing supplies them for a declared one.
  const limits = service.kind === 'compatible' ? { contextWindow: model.contextWindow ?? contextWindow } : {}
  const fields = Object.entries<JsonValue | undefined>({ ...model, ...limits })
  return Object.fromEntries(fields.filter(([, value]) => value !== undefined)) as JsonValue
}

/**
 * The compatibility switches a new endpoint is stored with.
 * @param service - what it connects to.
 * @param offer - offer that filled in the form, if any.
 * @returns the switches, or undefined for none.
 */
export function compatFor(service: EndpointService, offer: EndpointOffer | undefined): EndpointOffer['compat'] {
  if (offer?.compat !== undefined) return offer.compat
  // The adapter sends an unknown server OpenAI's `store` field, which strict servers refuse.
  return service.kind === 'compatible' && service.api === 'openai-completions' ? { supportsStore: false } : undefined
}

/** How a saved endpoint signs in: with a stored key, or without any. */
export type EndpointSignIn =
  | {
    readonly keyRef: string
    /** Whether the endpoint may be stored as keyless, which the adapter refuses beside a key. */
    readonly wasKeyless: boolean
  }
  | 'keyless'

function signInEdits(signIn: EndpointSignIn | undefined): [field: string, value: JsonValue | undefined][] {
  if (signIn === undefined) return []
  if (signIn === 'keyless') return [['apiKeyEnv', undefined], ['keyless', true]]
  // Written as false, because removing it could uncover a true from the deployment's own configuration.
  return [['apiKeyEnv', signIn.keyRef], ...signIn.wasKeyless ? [['keyless', false] satisfies [string, JsonValue]] : []]
}

/**
 * The settings edits that store a draft. Each edit names one field, so profile
 * fields this page does not show, such as headers and timeouts, survive.
 * @param id - route id.
 * @param draft - checked draft.
 * @param signIn - credential reference to record, or that the server needs no key; undefined leaves the stored sign-in as it is.
 * @param unshown - what the form does not show: the context window of a model whose field is empty, and the
 * compatibility switches to record, where undefined leaves the stored ones as they are.
 * @returns edits for the {@link ENDPOINTS_NS} row.
 */
export function endpointEdits(id: string, draft: EndpointDraft, signIn: EndpointSignIn | undefined, unshown: {
  readonly contextWindow: number
  readonly compat?: Readonly<Record<string, string | number | boolean>> | undefined
}): SettingsPathOpView[] {
  const at = (field: string): string[] => ['providers', id, field]
  const edit = (field: string, value: JsonValue | undefined): SettingsPathOpView =>
    value === undefined ? { op: 'unset', path: at(field) } : { op: 'set', path: at(field), value }
  const { service } = draft
  const api = service.kind === 'compatible' ? service.api : ''
  const baseURL = normalizeBaseURL(api, draft.baseURL)
  const name = draft.name.trim() || (service.kind === 'compatible' ? hostOf(baseURL) : '')
  return [
    ...signInEdits(signIn).map(([field, value]) => edit(field, value)),
    ...service.kind === 'compatible' ? [edit('api', service.api)] : [],
    ...unshown.compat === undefined ? [] : [edit('compat', { ...unshown.compat })],
    edit('baseURL', baseURL === '' ? undefined : baseURL),
    edit('displayName', name === '' ? undefined : name),
    // A catalog service with no list of its own offers every model it ships.
    edit('models', draft.models.length === 0 ? undefined : draft.models.map(model => storedModel(service, model, unshown.contextWindow))),
  ]
}

/**
 * The settings edits that make one model the default for new sessions.
 * @param provider - route id.
 * @param model - model id.
 * @returns edits for the {@link DEFAULT_MODEL_NS} row; the previous model's reasoning effort is cleared.
 */
export function defaultModelEdits(provider: string, model: string): SettingsPathOpView[] {
  return [
    { op: 'set', path: ['provider'], value: provider },
    { op: 'set', path: ['model'], value: model },
    { op: 'unset', path: ['reasoningEffort'] },
  ]
}

/**
 * The settings edits that choose the auxiliary model.
 * @param route - provider and model, or undefined for the automatic choice.
 * @returns edits for the {@link AUXILIARY_NS} row; the previous model's reasoning effort is cleared.
 */
export function auxiliaryModelEdits(route: { readonly provider: string; readonly model: string } | undefined): SettingsPathOpView[] {
  return [
    { op: 'set', path: ['model'], value: route === undefined ? 'automatic' : { provider: route.provider, model: route.model } },
    { op: 'unset', path: ['reasoningEffort'] },
  ]
}
