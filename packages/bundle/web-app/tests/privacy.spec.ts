/** The shipped web/desktop privacy defaults, and the override path that restores them. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { applyEntryPatches, parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { expect, it } from 'vitest'

/** Read a bundle patch file the way the loader parses it. */
function patches(file: string) {
  return parseEntryYaml(readFileSync(resolve(fileURLToPath(new URL('..', import.meta.url)), file), 'utf8')) as Array<{
    id?: string
    disabled?: unknown
    config?: Record<string, unknown>
    insert?: Array<{ id?: string; config?: Record<string, unknown> }>
  }>
}

/** All rows inserted by the shipped `web-app` bundle. */
function webAppRows() {
  return patches('cordis.patch.yml').flatMap(patch => patch.insert ?? [])
}

it('disables DeepSeek, telemetry, notification, recommendation, and probing rows in the privacy layer', () => {
  const privacy = patches('cordis.privacy.patch.yml')
  expect(privacy).toEqual([
    { id: 'desktop-product-telemetry', disabled: true },
    { id: 'product-analytics', disabled: true },
    { id: 'ui-settings-account', disabled: true },
    { id: 'ui-account-notifications', disabled: true },
    { id: 'deepseek-chat-import', disabled: true },
    { id: 'ui-settings-session-log', disabled: true },
    { id: 'plugin-recommendations', disabled: true },
    { id: 'client-ui-plugin-recommendations', disabled: true },
    { id: 'ui-plugin-manager', config: { registryProbeEnabled: false } },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
  ])

  const rows = webAppRows()
  const rowIds = new Set(rows.map(row => row.id))
  for (const entry of privacy) expect(rowIds.has(entry.id)).toBe(true)

  const configured = applyEntryPatches(rows, privacy, (message) => { throw new Error(message) }).data
  for (const id of [
    'desktop-product-telemetry',
    'product-analytics',
    'ui-settings-account',
    'ui-account-notifications',
    'deepseek-chat-import',
    'ui-settings-session-log',
    'plugin-recommendations',
    'client-ui-plugin-recommendations',
  ]) {
    expect(configured.find(row => row.id === id)?.disabled).toBe(true)
  }
  expect(configured.find(row => row.id === 'ui-plugin-manager')?.config).toEqual({ registryProbeEnabled: false })
  expect(configured.find(row => row.id === 'ui-settings-models')?.config).toEqual({ credentialOnboarding: false })
})

it('lets a later patch layer turn rows back on', () => {
  const analytics = webAppRows().filter(row => row.id === 'product-analytics')
  const configured = applyEntryPatches(analytics, [
    { id: 'product-analytics', disabled: true },
    // A user patch layer applies after the bundle's privacy layer.
    { id: 'product-analytics', disabled: false, config: { enabled: true, appVersion: 'user-version' } },
  ], (message) => { throw new Error(message) }).data
  expect(configured[0]!.disabled).toBe(false)
  expect(configured[0]!.config).toMatchObject({ enabled: true })
})

it('declares the privacy layer in the bundle manifest and the published files', () => {
  const manifest = JSON.parse(readFileSync(resolve(fileURLToPath(new URL('..', import.meta.url)), 'package.json'), 'utf8')) as {
    dsh: { bundle: { patch: string | string[] } }
    files: string[]
  }
  expect(manifest.dsh.bundle.patch).toEqual([
    './cordis.patch.yml',
    './cua.patch.yml',
    './presets/standard.patch.yml',
    './presets/chat.patch.yml',
    './presets/ptc.patch.yml',
    './presets/minimal.patch.yml',
    './presets/cordis.patch.yml',
    './cordis.privacy.patch.yml',
  ])
  expect(manifest.files).toContain('cordis.privacy.patch.yml')
})
