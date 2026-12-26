/** Staged settings of the built-in browser, using the shared Plugins form model. */
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  SettingsFormModel, settingsTextField, type SettingsFieldState, type SettingsFormActions, type SettingsFormScope, type SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { completeAddress } from './input.ts'

/** Fields of the browser plugin that change without a restart. */
export interface BrowserSettingsValue {
  localOnly: boolean
  allowLoopbackWithoutPrompt: boolean
  allowedOrigins: string[]
  blockedOrigins: string[]
  openWrittenPages: boolean
  headless: boolean
  executablePath: string
  cdpEndpoint: string
}

type FieldsOf<T> = { [K in keyof BrowserSettingsValue]: BrowserSettingsValue[K] extends T ? K : never }[keyof BrowserSettingsValue]

/** Switches of the form. */
export type SwitchField = FieldsOf<boolean>
/** Site lists of the form. */
export type SitesField = FieldsOf<string[]>
/** Text fields of the form. */
export type TextField = FieldsOf<string>

/** Current drafts and the shared form status. */
export interface BrowserSettingsState extends SettingsFormShell {
  readonly switches: Readonly<Record<SwitchField, boolean>>
  readonly sites: Readonly<Record<SitesField, readonly string[]>>
  readonly texts: Readonly<Record<TextField, SettingsFieldState>>
}

/** Registration-side form observable and edit callbacks. */
export interface BrowserSettingsInjected extends SettingsFormActions {
  readonly hooks: { readonly settings: SnapshotStore<BrowserSettingsState> }
  readonly change: (field: SwitchField, on: boolean) => void
  /** Stage one more site; false when the text names none. */
  readonly addSite: (field: SitesField, text: string) => boolean
  readonly removeSite: (field: SitesField, site: string) => void
}

/** The Host accepts the same addresses: unencrypted, on this computer. */
const LOCAL_ENDPOINT = /^(?:http|ws):\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?(?:\/\S*)?$/u

const listed = (text: string): string[] => text.split('\n').filter(site => site !== '')

const switchField = (field: SwitchField) => ({
  field, format: (value: unknown) => String(value === true), parse: (text: string) => ({ kind: 'set' as const, value: text === 'true' }),
})
const sitesField = (field: SitesField) => ({
  field, format: (value: unknown) => (value as readonly string[] | undefined ?? []).join('\n'),
  parse: (text: string) => ({ kind: 'set' as const, value: listed(text) }),
})

/**
 * Read a site the user typed.
 * @param field - an allowed site is one origin; a blocked one may also be a host name or a `*.` pattern.
 * @param text - an address, or a host name.
 * @returns the entry to save, or undefined when the text names no site.
 */
export function typedSite(field: SitesField, text: string): string | undefined {
  const entry = text.trim().toLowerCase()
  const complete = /^https?:\/\//u.test(entry)
  const pattern = field === 'blockedOrigins' && !complete && entry.startsWith('*.')
  const host = pattern ? entry.slice(2) : entry
  // An allowed site without a scheme means the address the panel would open. Only the host of a blocked one is kept.
  const withScheme = field === 'allowedOrigins' ? completeAddress(host) : `https://${host}`
  const address = complete ? entry : withScheme
  if (host === '' || (!complete && host.includes('://')) || !URL.canParse(address)) return undefined
  const url = new URL(address)
  if (url.hostname.includes('*') || url.username !== '' || url.password !== '') return undefined
  if (pattern) return `*.${url.hostname}`
  return field === 'blockedOrigins' && !complete ? url.host : url.origin
}

/** Stages every change until the user saves the form. */
export class BrowserSettingsForm {
  private readonly form: SettingsFormModel<BrowserSettingsValue>
  private readonly state: SnapshotStore<BrowserSettingsState>

  /** @param scope - Host-backed configuration form of the browser row. */
  constructor(scope: SettingsFormScope<BrowserSettingsValue>) {
    const endpoint = settingsTextField('cdpEndpoint')
    const form = this.form = new SettingsFormModel(scope, [
      switchField('localOnly'), switchField('allowLoopbackWithoutPrompt'), switchField('openWrittenPages'), switchField('headless'),
      sitesField('allowedOrigins'), sitesField('blockedOrigins'), settingsTextField('executablePath'),
      { ...endpoint, parse: text => text.trim() === '' || LOCAL_ENDPOINT.test(text.trim()) ? endpoint.parse(text) : undefined },
    ])
    const on = (field: SwitchField): boolean => form.field(field).text === 'true'
    this.state = form.bind(() => ({
      ...form.shell(),
      switches: {
        localOnly: on('localOnly'), allowLoopbackWithoutPrompt: on('allowLoopbackWithoutPrompt'),
        openWrittenPages: on('openWrittenPages'), headless: on('headless'),
      },
      sites: { allowedOrigins: listed(form.field('allowedOrigins').text), blockedOrigins: listed(form.field('blockedOrigins').text) },
      texts: { executablePath: form.field('executablePath'), cdpEndpoint: form.field('cdpEndpoint') },
    }))
  }

  /**
   * Build the registration face for the bundle's page.
   * @returns draft observable and edit actions.
   */
  inject(): BrowserSettingsInjected {
    const actions = this.form.actions()
    const sites = (field: SitesField): readonly string[] => this.state.getSnapshot().sites[field]
    const stage = (field: SitesField, next: readonly string[]): void => { actions.edit(field, next.join('\n')) }
    return {
      ...actions,
      hooks: { settings: this.state },
      change: (field, on) => { actions.edit(field, String(on)) },
      addSite: (field, text) => {
        const site = typedSite(field, text)
        if (site === undefined) return false
        if (!sites(field).includes(site)) stage(field, [...sites(field), site])
        return true
      },
      removeSite: (field, site) => { stage(field, sites(field).filter(other => other !== site)) },
    }
  }

  /** Release the accepted-value subscription. */
  dispose(): void { this.form.dispose() }
}
