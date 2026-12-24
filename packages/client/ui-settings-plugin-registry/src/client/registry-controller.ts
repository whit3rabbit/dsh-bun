/** The page's staged form over the `plugin-manager` settings namespace. */

import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  SettingsFormModel, settingsTextField,
  type SettingsFieldSpec, type SettingsFieldState, type SettingsFormActions, type SettingsFormScope, type SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Namespace of the plugin manager's settings; a client package must not import the Host package that owns it. */
export const PLUGIN_MANAGER_NS = 'plugin-manager'

/** The plugin manager field this page edits. */
export interface PluginRegistrySettings {
  /** npm registry asked first, as an http(s) URL. */
  registry?: string
}

/** What the page renders. */
export interface PluginRegistryState extends SettingsFormShell {
  /** Default registry address. */
  registry: SettingsFieldState
}

/** The registration-side face the page's slot entry injects. */
export interface PluginRegistryFace extends SettingsFormActions {
  hooks: {
    /** Page snapshot bound by the renderer as usePluginRegistry. */
    pluginRegistry: SnapshotStore<PluginRegistryState>
  }
}

/**
 * The registry field. A user name or password is refused because the address is saved in a plain configuration file
 * and passed on the package manager's command line; `.npmrc` holds credentials.
 */
const registryField: SettingsFieldSpec = {
  ...settingsTextField('registry'),
  parse: (text) => {
    const trimmed = text.trim()
    if (trimmed === '') return { kind: 'clear' }
    if (!URL.canParse(trimmed)) return undefined
    const { protocol, username, password, search, hash, href } = new URL(trimmed)
    if ((protocol !== 'http:' && protocol !== 'https:') || username + password + search + hash !== '') return undefined
    return { kind: 'set', value: href }
  },
}

/** Bridges the `plugin-manager` scope onto the page's staged form. */
export class PluginRegistryController {
  private readonly form: SettingsFormModel<PluginRegistrySettings>
  private readonly store: SnapshotStore<PluginRegistryState>

  /** @param scope - the bound settings scope for the `plugin-manager` namespace. */
  constructor(scope: SettingsFormScope<PluginRegistrySettings>) {
    this.form = new SettingsFormModel(scope, [registryField])
    this.store = this.form.bind(() => ({ ...this.form.shell(), registry: this.form.field('registry') }))
  }

  /**
   * Build the face the page's slot registration injects.
   * @returns the page's snapshot and its form actions.
   */
  inject(): PluginRegistryFace {
    return { hooks: { pluginRegistry: this.store }, ...this.form.actions() }
  }

  /** Release accepted-value subscriptions. */
  dispose(): void { this.form.dispose() }
}
