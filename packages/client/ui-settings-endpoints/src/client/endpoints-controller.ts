/**
 * The Models page's state and Host calls: the saved endpoints with their key
 * states, the default model, and at most one open form. Components render the
 * published snapshot and call the actions; they never see the context.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { CredentialInfo, LlmDiscoveredModel } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsDescribeFace } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  AUXILIARY_NS, DEFAULT_MODEL_NS, ENDPOINTS_NS, HOSTED_SERVICES, UNKNOWN_CONTEXT_WINDOW,
  auxiliaryModelEdits, compatFor, defaultModelEdits, describeModels, endpointEdits, hostOf, keyRefFor, normalizeBaseURL, offersOf,
  problemsOf, routeIdFor, serviceOf,
  type EndpointDraft, type EndpointModel, type EndpointOffer, type EndpointProblem, type EndpointService, type EndpointSignIn,
} from './endpoint.ts'

/** One saved endpoint. */
export interface EndpointRow {
  readonly id: string
  readonly name: string
  readonly service: EndpointService
  readonly baseURL: string
  readonly models: readonly EndpointModel[]
  /** Credential reference the endpoint names, when it names one. */
  readonly keyRef: string | undefined
  /** Whether requests are sent without a key. */
  readonly keyless: boolean
  /** State of that reference; absent when it could not be read. */
  readonly key: CredentialInfo | undefined
  /** Whether the user's own settings hold the whole endpoint, so removing it is possible. */
  readonly removable: boolean
  /** Adapter diagnostic for a stored endpoint it cannot serve. */
  readonly error: string | undefined
  /** Named service with this provider id. */
  readonly offer: EndpointOffer | undefined
}

/** One selectable model, grouped under its endpoint by the page. */
export interface SelectableEndpoint {
  readonly id: string
  readonly name: string
  readonly models: readonly { readonly id: string; readonly name: string }[]
}

/** A chosen provider and model; `usable` is false when no endpoint offers it. */
export interface ModelChoice {
  readonly provider: string
  readonly model: string
  readonly usable: boolean
}

/** The model shared by session titles and other small tasks. */
export interface AuxiliaryModelState {
  /** Pinned model; absent while the choice is automatic. */
  readonly chosen: ModelChoice | undefined
  /** Whether the automatic choice is the conversation's own model, rather than a candidate set in configuration. */
  readonly followsConversation: boolean
}

/** The open form. */
export interface EndpointForm {
  /** Endpoint being edited; absent for a new one. */
  readonly editing: EndpointRow | undefined
  /** Id a new endpoint was already stored under, when a later step of that save failed. */
  readonly storedId: string | undefined
  /** Settings revision the next save is checked against. */
  readonly revision: number
  readonly draft: EndpointDraft
  /** Offer behind the chosen service or the edited endpoint. */
  readonly offer: EndpointOffer | undefined
  /** Models the endpoint reported, shown beside the chosen ones. */
  readonly listed: readonly EndpointModel[]
  readonly listing: 'idle' | 'loading' | 'loaded'
  readonly listingError: string | undefined
  /** Whether no usable default model existed when the form opened. */
  readonly needsDefault: boolean
  /** Problems the last refused save found. */
  readonly problems: readonly EndpointProblem[]
  readonly saving: boolean
  /** Host refusal of the last save. */
  readonly failure: 'conflict' | { readonly message: string } | undefined
}

/** Page snapshot. */
export interface EndpointsState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly error: string | undefined
  /** Whether the Host accepts settings writes. */
  readonly writable: boolean
  readonly endpoints: readonly EndpointRow[]
  /** Services the form lists by name. */
  readonly offers: readonly EndpointOffer[]
  readonly selectable: readonly SelectableEndpoint[]
  /** Default for new sessions. */
  readonly defaultModel: ModelChoice
  /** Refusal of the last default-model change. */
  readonly defaultError: string | undefined
  /** Absent when the profile has no auxiliary model service. */
  readonly auxiliary: AuxiliaryModelState | undefined
  /** Refusal of the last auxiliary-model change. */
  readonly auxiliaryError: string | undefined
  readonly form: EndpointForm | undefined
  readonly removal: { readonly row: EndpointRow; readonly busy: boolean; readonly error: string | undefined } | undefined
}

/** What the page's components may do. */
export interface EndpointsActions {
  /** Load or reload the page. */
  readonly load: () => void
  /** Open the form for a new endpoint. */
  readonly add: () => void
  /** Open the form for a saved endpoint. */
  readonly edit: (row: EndpointRow) => void
  /** Close the form and drop its draft. */
  readonly close: () => void
  /** Change form fields other than the service. */
  readonly change: (fields: Partial<Omit<EndpointDraft, 'service'>>) => void
  /** Change what the form connects to; the model choice starts over. */
  readonly changeService: (service: EndpointService) => void
  /** Ask the endpoint which models it serves. */
  readonly fetchModels: () => void
  /** Add or drop one model. */
  readonly toggleModel: (id: string) => void
  /** Replace the chosen model that has the same id. */
  readonly changeModel: (model: EndpointModel) => void
  /** Check and store the form. */
  readonly save: () => void
  /** Make a model the default for new sessions. */
  readonly setDefault: (provider: string, model: string) => void
  /** Pin the auxiliary model, or make the choice automatic when none is given. */
  readonly setAuxiliary: (route?: { readonly provider: string; readonly model: string }) => void
  /** Ask to remove an endpoint. */
  readonly askRemove: (row: EndpointRow) => void
  /** Dismiss the removal question. */
  readonly cancelRemove: () => void
  /** Remove the endpoint in question and its stored key. */
  readonly confirmRemove: () => void
}

/** References one `credentials.describe` call accepts. */
const DESCRIBE_LIMIT = 64

const EMPTY_STATE: EndpointsState = {
  status: 'idle', error: undefined, writable: false, endpoints: [], offers: [], selectable: [],
  defaultModel: { provider: '', model: '', usable: false }, defaultError: undefined,
  auxiliary: undefined, auxiliaryError: undefined, form: undefined, removal: undefined,
}

/** The named member of a plain object, or undefined. */
function memberOf(value: JsonValue | undefined, key: string): JsonValue | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.hasOwn(value, key) ? value[key] : undefined
}

/** A nonempty string, or undefined. */
function text(value: JsonValue | undefined): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** Stored models that carry an id. */
function modelsOf(value: JsonValue | undefined): EndpointModel[] {
  return Array.isArray(value) ? value.filter((model): model is EndpointModel & JsonValue => text(memberOf(model, 'id')) !== undefined) : []
}

/**
 * Whether a saved endpoint works without a newly typed key. One that names no
 * credential signs in another way, such as a header or the environment, and an
 * unreadable key state is no evidence that the key is missing.
 */
function keepsSignIn(editing: EndpointRow | undefined): boolean {
  return editing !== undefined && (editing.keyRef === undefined || editing.key?.configured !== false)
}

/**
 * Whether the form may be sent or saved with an empty key. Only the user knows whether a server they entered
 * themselves needs one; a named service says so in its offer.
 */
function keyOptional({ draft: { service }, editing, offer }: EndpointForm): boolean {
  if (editing !== undefined) return keepsSignIn(editing) || offer?.keyless === true
  return offer === undefined ? service.kind === 'compatible' : offer.keyless === true
}

/** Owns the page snapshot and every Host call behind it. */
export class EndpointsController {
  /** Page snapshot. */
  readonly store: SnapshotStore<EndpointsState> = createSnapshotStore(EMPTY_STATE)

  /** Identifies the current read; an older answer is dropped. */
  private reads = 0
  /** Identifies the current model listing; closing or repointing the form drops an older answer. */
  private listings = 0

  /**
   * @param ctx - plugin context declaring the `credentials`, `llm`, `models`, and `settings` Remotes.
   * @param settings - the shared settings mirror.
   */
  constructor(private readonly ctx: ClientContext, private readonly settings: SettingsDescribeFace) {}

  /** Reload after a pushed change, once the page has been opened. */
  refresh(): void {
    if (this.store.getSnapshot().status !== 'idle') void this.load()
  }

  /**
   * Read endpoints, key states, and the default model.
   * @returns settlement once this read is published or superseded.
   */
  async load(): Promise<void> {
    const read = ++this.reads
    if (this.store.getSnapshot().status !== 'ready') this.patch({ status: 'loading', error: undefined })
    try {
      const next = await this.read()
      if (read === this.reads) this.patch({ status: 'ready', error: undefined, ...next })
    } catch (error) {
      if (read === this.reads) this.patch({ status: 'error', error: error instanceof Error ? error.message : String(error) })
    }
  }

  private async read(): Promise<Partial<EndpointsState>> {
    const [directory, catalog] = await Promise.all([
      this.ctx.remote.llm.listConfigurableProviders(), this.ctx.remote.models.catalog(), this.settings.ensure(),
    ])
    if (!directory.ok) throw directory.error
    if (!catalog.ok) throw catalog.error
    const mirrored = this.settings.getSnapshot()
    if (mirrored.view === undefined) throw new Error(mirrored.error ?? '')
    const row = mirrored.view.namespaces.find(namespace => namespace.ns === ENDPOINTS_NS)
    const providers = memberOf(row?.value, 'providers')
    const owned = memberOf(row?.user, 'providers')
    const inherited = memberOf(row?.base, 'providers')
    const saved = directory.value.flatMap((entry) => {
      const profile = entry.settingsNs === ENDPOINTS_NS ? memberOf(providers, entry.provider) : undefined
      return profile === undefined ? [] : [{ entry, profile, keyRef: text(memberOf(profile, 'apiKeyEnv')) }]
    })
    const offers = offersOf(directory.value, saved.map(({ entry }) => entry.provider))
    const keys = await this.describeKeys(saved.flatMap(({ keyRef }) => keyRef ?? []))
    const endpoints = saved.map(({ entry, profile, keyRef }): EndpointRow => {
      return {
        id: entry.provider,
        name: entry.displayName,
        service: serviceOf(entry, text(memberOf(profile, 'api'))),
        baseURL: text(memberOf(profile, 'baseURL')) ?? '',
        // The user layer omits the defaults that the resolved profile fills in.
        models: modelsOf(memberOf(memberOf(owned, entry.provider), 'models') ?? memberOf(profile, 'models')),
        keyRef,
        keyless: memberOf(profile, 'keyless') === true,
        key: keyRef === undefined ? undefined : keys[keyRef],
        removable: memberOf(owned, entry.provider) !== undefined && memberOf(inherited, entry.provider) === undefined,
        error: entry.error,
        offer: offers.find(offer => offer.id === entry.provider),
      }
    })
    const { default: selection, groups, auxiliaryAutomatic } = catalog.value
    const choice = (provider: string, model: string): ModelChoice => ({
      provider, model, usable: groups.some(group => group.id === provider && group.models.some(item => item.id === model)),
    })
    const auxiliaryRow = mirrored.view.namespaces.find(namespace => namespace.ns === AUXILIARY_NS)
    const pinned = memberOf(auxiliaryRow?.value, 'model')
    const pinnedProvider = text(memberOf(pinned, 'provider'))
    const pinnedModel = text(memberOf(pinned, 'model'))
    return {
      writable: mirrored.view.writable && row !== undefined,
      endpoints,
      offers,
      selectable: groups,
      defaultModel: choice(selection.provider, selection.model),
      auxiliary: auxiliaryRow === undefined ? undefined : {
        chosen: pinnedProvider === undefined || pinnedModel === undefined ? undefined : choice(pinnedProvider, pinnedModel),
        followsConversation: auxiliaryAutomatic === 'primary',
      },
    }
  }

  /** Key states by reference; an unreadable state is left out, and the row then shows none. */
  private async describeKeys(refs: readonly string[]): Promise<Record<string, CredentialInfo>> {
    const unique = [...new Set(refs)]
    const keys: Record<string, CredentialInfo> = {}
    for (let index = 0; index < unique.length; index += DESCRIBE_LIMIT) {
      const response = await this.ctx.remote.credentials.describe(unique.slice(index, index + DESCRIBE_LIMIT))
      if (response.ok) Object.assign(keys, response.value)
    }
    return keys
  }

  /**
   * The actions the page's components call.
   * @returns callbacks bound to this controller.
   */
  actions(): EndpointsActions {
    return {
      load: () => { void this.load() },
      add: () => { this.open(undefined) },
      edit: (row) => { this.open(row) },
      close: () => { this.closeForm() },
      change: (fields) => { this.changeForm(form => ({ draft: { ...form.draft, ...fields } })) },
      changeService: (service) => { this.changeService(service) },
      fetchModels: () => { void this.fetchModels() },
      toggleModel: (id) => { this.toggleModel(id) },
      changeModel: (model) => {
        this.changeForm(({ draft }) => ({
          draft: { ...draft, models: draft.models.map(current => current.id === model.id ? model : current) },
        }))
      },
      save: () => { void this.save() },
      setDefault: (provider, model) => { void this.setDefault(provider, model) },
      setAuxiliary: (route) => { void this.setAuxiliary(route) },
      askRemove: (row) => { this.patch({ removal: { row, busy: false, error: undefined } }) },
      cancelRemove: () => { if (this.store.getSnapshot().removal?.busy !== true) this.patch({ removal: undefined }) },
      confirmRemove: () => { void this.confirmRemove() },
    }
  }

  private open(row: EndpointRow | undefined): void {
    const { defaultModel } = this.store.getSnapshot()
    // The protocol most local servers and gateways speak. It names no vendor and is not contacted until the user asks.
    const service: EndpointService = row?.service ?? { kind: 'compatible', api: 'openai-completions' }
    this.listings += 1
    this.patch({
      form: {
        editing: row,
        storedId: undefined,
        revision: this.revision(),
        draft: {
          service, name: row?.name === row?.id ? '' : row?.name ?? '', baseURL: row?.baseURL ?? '', key: '',
          models: row?.models ?? [], defaultModel: '',
        },
        offer: row?.offer,
        listed: [], listing: 'idle', listingError: undefined,
        needsDefault: !defaultModel.usable, problems: [], saving: false, failure: undefined,
      },
    })
    this.fetchInstalled(service)
  }

  /** List a service whose installed catalog answers without a network request. */
  private fetchInstalled(service: EndpointService): void {
    if (service.kind === 'catalog' && service.live !== true) void this.fetchModels()
  }

  /** Revision of the endpoint settings in the shared mirror. */
  private revision(): number {
    return this.settings.getSnapshot().view?.namespaces.find(namespace => namespace.ns === ENDPOINTS_NS)?.revision ?? 0
  }

  private closeForm(): void {
    this.listings += 1
    this.patch({ form: undefined })
  }

  private changeService(service: EndpointService): void {
    this.listings += 1
    const { offers } = this.store.getSnapshot()
    const chosen = offers.find(({ id }) => id === (service.kind === 'catalog' ? service.provider : service.offer))
    this.changeForm(({ draft, editing, offer: previous }) => {
      const listing = { listed: [], listing: 'idle', listingError: undefined } as const
      // Two protocols of one address serve the same models, so changing only the protocol keeps them.
      const keep = editing !== undefined || chosen === undefined && previous === undefined
      if (keep) return { draft: { ...draft, service }, ...listing }
      // A name the user typed stays; one that the previous service filled in goes with it.
      const name = draft.name === (previous?.name ?? '') ? chosen?.name ?? '' : draft.name
      return {
        draft: { ...draft, service, name, models: [], defaultModel: '', baseURL: chosen?.baseURL ?? '' },
        offer: chosen, problems: [], ...listing,
      }
    })
    this.fetchInstalled(service)
  }

  private toggleModel(id: string): void {
    this.changeForm(({ draft, offer, listed, needsDefault }) => {
      const chosen = draft.models.some(model => model.id === id)
      // An installed catalog already knows its models' limits; an entry with only an id inherits them.
      const inherits = draft.service.kind === 'catalog'
      const added: EndpointModel = (inherits && draft.service.live !== true ? undefined : listed.find(model => model.id === id))
        ?? (inherits ? { id } : { id, contextWindow: offer?.contextWindow ?? UNKNOWN_CONTEXT_WINDOW })
      const models = chosen ? draft.models.filter(model => model.id !== id) : [...draft.models, added]
      const kept = models.some(model => model.id === draft.defaultModel) ? draft.defaultModel : ''
      return { draft: { ...draft, models, defaultModel: needsDefault && kept === '' ? models[0]?.id ?? '' : kept } }
    })
  }

  private async fetchModels(): Promise<void> {
    const form = this.store.getSnapshot().form
    if (form === undefined) return
    const { draft, editing } = form
    const { service } = draft
    if (service.kind === 'compatible') {
      // Without an address or a usable key the endpoint cannot answer, so those problems are shown instead.
      const blocking = problemsOf(draft, { keyOptional: keyOptional(form), needsDefault: false })
        .filter(problem => problem !== 'modelsMissing')
      if (blocking.length > 0) { this.changeForm(() => ({ problems: blocking })); return }
    }
    const listing = ++this.listings
    this.changeForm(() => ({ listing: 'loading', listingError: undefined }))
    const key = draft.key.trim()
    const typedKey = key === '' ? {} : { apiKey: key }
    // The Host reads the stored key itself when the form holds no new one.
    const saved = editing === undefined ? {} : { provider: editing.id }
    const [answer, installed] = await Promise.all([
      this.ctx.remote.llm.discoverModels(ENDPOINTS_NS, service.kind === 'catalog'
        ? { provider: service.provider }
        : { baseURL: normalizeBaseURL(service.api, draft.baseURL), api: service.api, ...typedKey, ...saved }),
      service.kind === 'catalog' ? [] : this.installedModels(),
    ])
    if (listing !== this.listings) return
    if (!answer.ok) {
      this.changeForm(() => ({ listing: 'idle', listingError: answer.error.message }))
      return
    }
    const listed = service.kind === 'catalog' && service.live !== true
      ? answer.value.map(({ id, name }): EndpointModel => name === undefined ? { id } : { id, name })
      : describeModels(answer.value, installed, form.offer?.contextWindow)
    this.changeForm(() => ({ listing: 'loaded', listed }))
  }

  /** Models of the installed OpenAI and Anthropic catalogs, which the Host answers without a network request. */
  private async installedModels(): Promise<LlmDiscoveredModel[]> {
    const answers = await Promise.all(Object.keys(HOSTED_SERVICES)
      .map(provider => this.ctx.remote.llm.discoverModels(ENDPOINTS_NS, { provider })))
    return answers.flatMap(answer => answer.ok ? answer.value : [])
  }

  private async save(): Promise<void> {
    const { form } = this.store.getSnapshot()
    if (form === undefined || form.saving) return
    const { draft } = form
    const problems = problemsOf(draft, { keyOptional: keyOptional(form), needsDefault: form.needsDefault })
    this.changeForm(() => ({ problems, failure: undefined, saving: problems.length === 0 }))
    if (problems.length > 0) return
    const failure = await this.commit(draft, form)
    if (failure !== undefined) { this.changeForm(() => ({ failure, saving: false })); return }
    this.closeForm()
    await this.load()
  }

  /**
   * Store the key, then the endpoint, then the default model. A typed key goes
   * first so that the endpoint never becomes selectable without it, and
   * every step may be repeated after a later one fails.
   */
  private async commit(draft: EndpointDraft, form: EndpointForm): Promise<EndpointForm['failure']> {
    const { editing, offer } = form
    const directory = await this.ctx.remote.llm.listConfigurableProviders()
    if (!directory.ok) return { message: directory.error.message }
    // A named service keeps its own id, except when that one is configured already.
    const id = editing?.id ?? form.storedId ?? (offer?.added === false
      ? offer.id
      : routeIdFor(draft.name.trim() || hostOf(draft.baseURL), directory.value.map(entry => entry.provider)))
    const keyRef = editing?.keyRef ?? keyRefFor(id)
    const key = draft.key.trim()
    if (key !== '') {
      const stored = await this.ctx.remote.credentials.set(keyRef, key)
      if (!stored.ok) return { message: stored.error.message }
    }
    const written = await this.ctx.remote.settings.mutate(ENDPOINTS_NS, endpointEdits(id, draft, await this.signInOf(form, keyRef), {
      contextWindow: offer?.contextWindow ?? UNKNOWN_CONTEXT_WINDOW,
      compat: editing === undefined ? compatFor(draft.service, offer) : undefined,
    }), form.revision)
    if (!written.ok) {
      if (written.error.code !== 'settings/conflict') return { message: written.error.message }
      // Saving again is the user's decision to write over what changed, so it is checked against that newer revision.
      this.changeForm(() => ({ revision: this.revision() }))
      return 'conflict'
    }
    this.settings.acceptView(written.value)
    this.changeForm(() => ({ storedId: id, revision: written.value.revision }))
    if (draft.defaultModel === '') return undefined
    return await this.writeDefault(id, draft.defaultModel)
  }

  /** The sign-in to record for a save; undefined keeps the one the endpoint has. */
  private async signInOf({ draft, editing, offer, storedId }: EndpointForm, keyRef: string): Promise<EndpointSignIn | undefined> {
    // An earlier, half-finished save of a new endpoint may have recorded that it needs no key.
    if (draft.key.trim() !== '') return { keyRef, wasKeyless: editing?.keyless ?? storedId !== undefined }
    if (editing !== undefined) return undefined
    // A named service uses a key that its reference may already hold. A server the user entered never gets one unasked.
    const held = offer !== undefined && (await this.describeKeys([keyRef]))[keyRef]?.configured !== false
    return held ? { keyRef, wasKeyless: storedId !== undefined } : 'keyless'
  }

  private async writeDefault(provider: string, model: string): Promise<{ readonly message: string } | undefined> {
    const written = await this.ctx.remote.settings.mutate(DEFAULT_MODEL_NS, defaultModelEdits(provider, model), undefined)
    if (!written.ok) return { message: written.error.message }
    this.settings.acceptView(written.value)
    return undefined
  }

  private async setDefault(provider: string, model: string): Promise<void> {
    this.patch({ defaultError: undefined })
    const failure = await this.writeDefault(provider, model)
    if (failure !== undefined) this.patch({ defaultError: failure.message })
    await this.load()
  }

  private async setAuxiliary(route: { readonly provider: string; readonly model: string } | undefined): Promise<void> {
    this.patch({ auxiliaryError: undefined })
    const written = await this.ctx.remote.settings.mutate(AUXILIARY_NS, auxiliaryModelEdits(route), undefined)
    if (written.ok) this.settings.acceptView(written.value)
    else this.patch({ auxiliaryError: written.error.message })
    await this.load()
  }

  private async confirmRemove(): Promise<void> {
    const removal = this.store.getSnapshot().removal
    if (removal === undefined || removal.busy) return
    const { row } = removal
    this.patch({ removal: { row, busy: true, error: undefined } })
    // The key goes first: if the settings write then fails, the row is still there to retry from.
    const error = await this.removeKey(row) ?? await this.removeProfile(row)
    this.patch({ removal: error === undefined ? undefined : { row, busy: false, error } })
    await this.load()
  }

  /** Delete the stored key when this page chose its reference; another reference may serve other features. */
  private async removeKey(row: EndpointRow): Promise<string | undefined> {
    if (row.keyRef !== keyRefFor(row.id) || row.key?.configured !== true || !row.key.writable) return undefined
    const removed = await this.ctx.remote.credentials.unset(row.keyRef)
    return removed.ok ? undefined : removed.error.message
  }

  private async removeProfile(row: EndpointRow): Promise<string | undefined> {
    const written = await this.ctx.remote.settings.mutate(ENDPOINTS_NS, [{ op: 'unset', path: ['providers', row.id] }], undefined)
    if (!written.ok) return written.error.message
    this.settings.acceptView(written.value)
    return undefined
  }

  private patch(next: Partial<EndpointsState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...next })
  }

  /** Change the open form; a call that lands after the form closed changes nothing. */
  private changeForm(next: (form: EndpointForm) => Partial<EndpointForm>): void {
    const { form } = this.store.getSnapshot()
    if (form !== undefined) this.patch({ form: { ...form, ...next(form) } })
  }
}
