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

/** The shipped `product-analytics` row. */
function analyticsRow() {
  const rows = patches('cordis.patch.yml').flatMap(patch => patch.insert ?? []).filter(row => row.id === 'product-analytics')
  expect(rows).toHaveLength(1)
  return rows[0]!
}

it('keeps the product-analytics row mounted but refuses collection by default', () => {
  // The stock row ships collection enabled; the privacy layer turns it off.
  expect(analyticsRow().config).toMatchObject({ enabled: true })

  const privacy = patches('cordis.privacy.patch.yml')
  expect(privacy).toEqual([{
    id: 'product-analytics',
    config: { enabled: false, appVersion: { __jsExpr: 'process.env.DSH_CLIENT_VERSION' } },
  }])

  const configured = applyEntryPatches([analyticsRow()], privacy, (message) => { throw new Error(message) }).data
  // The row stays mounted, so the Desktop policy surface still answers and the
  // welcome screen still reads the collection policy.
  expect(configured[0]!.disabled).toEqual(analyticsRow().disabled)
  expect(configured[0]!.config).toMatchObject({ enabled: false })
})

it('lets a later patch layer turn the collector back on', () => {
  const configured = applyEntryPatches([analyticsRow()], [
    ...patches('cordis.privacy.patch.yml'),
    // A user patch layer applies after the bundle's privacy layer.
    { id: 'product-analytics', config: { enabled: true, appVersion: 'user-version' } },
  ], (message) => { throw new Error(message) }).data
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
