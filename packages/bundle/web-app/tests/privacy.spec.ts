/** The shipped web/desktop privacy defaults, and the override path that restores them. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { applyEntryPatches, parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { evaluate } from '@deepseek-ai/cordis-plugin-loader'
import { describe, expect, it, vi } from 'vitest'

/** Read a bundle patch file the way the loader parses it. */
function patches(file: string) {
  return parseEntryYaml(readFileSync(resolve(fileURLToPath(new URL('..', import.meta.url)), file), 'utf8')) as PatchOptions[]
}

/** All rows inserted by the shipped `web-app` bundle. */
function webAppRows() {
  return patches('cordis.patch.yml').flatMap(patch => patch.insert ?? [])
}

it('disables DeepSeek, telemetry, notification, recommendation, and probing rows in the privacy layer', () => {
  const all = patches('cordis.privacy.patch.yml')
  // The page policy row has its own test below.
  const privacy = all.filter(patch => patch.id !== 'web-runtime')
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
    { insert: [{ id: 'ui-settings-plugin-registry', name: '@deepseek-ai/dsh-client-ui-settings-plugin-registry' }] },
    { id: 'ui-settings-models', disabled: true },
    { insert: [{ id: 'ui-settings-endpoints', name: '@deepseek-ai/dsh-client-ui-settings-endpoints' }] },
  ])

  const rows = webAppRows()
  for (const { id } of privacy) if (id !== undefined) expect(rows.some(row => row.id === id)).toBe(true)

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
    'ui-settings-models',
  ]) {
    expect(configured.find(row => row.id === id)?.disabled).toBe(true)
  }
  expect(configured.find(row => row.id === 'ui-plugin-manager')?.config).toEqual({ registryProbeEnabled: false })
  expect(configured.find(row => row.id === 'ui-settings-endpoints')?.disabled).toBeUndefined()
})

describe('desktop page policy', () => {
  const config = patches('cordis.privacy.patch.yml').find(patch => patch.id === 'web-runtime')!.config as Record<string, unknown>
  const { contentSecurityPolicy, ...rest } = config

  /** Evaluate the row's policy expression as the Loader would, for one value of `DSH_DESKTOP`. */
  function policy(desktop: string | undefined): unknown {
    vi.stubEnv('DSH_DESKTOP', desktop)
    try {
      return evaluate({}, (contentSecurityPolicy as { __jsExpr: string }).__jsExpr)
    } finally {
      vi.unstubAllEnvs()
    }
  }

  it('repeats the rest of the shipped web-runtime config', () => {
    expect(rest).toEqual(webAppRows().find(row => row.id === 'web-runtime')?.config)
  })

  it('allows only the page itself and loopback addresses in the desktop window', () => {
    const directives = new Map((policy('1') as string).split(';').map((directive) => {
      const [name, ...sources] = directive.trim().split(' ')
      return [name, sources] as const
    }))
    expect([...directives.keys()]).toEqual(['default-src', 'base-uri', 'form-action'])
    for (const source of [...directives.values()].flat()) {
      expect(source).toMatch(/^(?:'self'|'unsafe-inline'|'unsafe-eval'|blob:|data:|(?:http|ws):\/\/(?:127\.0\.0\.1|localhost):\*)$/u)
    }
  })

  it('leaves the page served to a browser unchanged', () => {
    expect(policy(undefined)).toBeUndefined()
  })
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
