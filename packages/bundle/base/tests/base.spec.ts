/**
 * The bundle's substance is its patch file: the `dsh.bundle.patch` manifest
 * field must name a real, parseable patch list.
 */

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyEntryPatches, parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { evaluate } from '@deepseek-ai/cordis-plugin-loader'

describe('dsh-base bundle', () => {
  it('declares a parseable patch list through the dsh.bundle.patch manifest field', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>
      dsh?: { bundle?: { patch?: string } }
    }
    expect(manifest.dsh?.bundle?.patch).toEqual(['./cordis.patch.yml', './cordis.privacy.patch.yml'])
    const parsed = parseEntryYaml(readFileSync(resolve(root, 'cordis.patch.yml'), 'utf8'))
    expect(Array.isArray(parsed)).toBe(true)
    // The base layer is one insert list over the empty profile root.
    const rows = (parsed as { insert?: { id?: string; name?: string; config?: Record<string, unknown>; disabled?: boolean }[] }[]).flatMap(
      patch => patch.insert ?? [],
    )
    expect(rows.length).toBeGreaterThan(50)
    expect(rows.some(row => row.id === 'agent-loop')).toBe(true)
    expect(rows.filter(row => row.name?.startsWith('@deepseek-ai/dsh-tool-registry-'))
      .map(({ id, name, disabled = false }) => [id, name, disabled])).toEqual([
      ['tool-registry-native', '@deepseek-ai/dsh-tool-registry-native', false],
      ['tool-registry-ptc', '@deepseek-ai/dsh-tool-registry-ptc', true],
    ])
    expect(rows.find(row => row.id === 'session-search-sqlite')?.config).toEqual({ warmup: false })
    expect(rows.find(row => row.id === 'session-telemetry-otel')?.disabled).toBeUndefined()
    expect(rows.find(row => row.id === 'session-telemetry-otel')?.config?.['mode']).toBe('FEEDBACK_ONLY')
    expect(rows.find(row => row.id === 'hmr')).toMatchObject({
      config: { root: [] },
    })
    expect(rows.filter(row => row.id === 'subagent-codex')).toHaveLength(0)
    expect(rows.filter(row => row.id === 'subagent-claude-code')).toHaveLength(0)
    expect(rows.find(row => row.id === 'web')?.config).toEqual({ fetchProvider: 'http' })
    expect(rows.find(row => row.id === 'web-deepseek-api')).toEqual({ id: 'web-deepseek-api', name: '@deepseek-ai/dsh-web-deepseek-api' })
    expect(rows.find(row => row.id === 'web-fetch-http')).toBeDefined()
    expect(rows.find(row => row.id === 'web-search-deepseek')).toMatchObject({
      name: '@deepseek-ai/dsh-web-search-deepseek', config: { apiKeyEnv: 'DEEPSEEK_API_KEY' },
    })
    expect(rows.find(row => row.id === 'tool-web')?.config).toMatchObject({ fetch: true })
    expect(manifest.dependencies).not.toHaveProperty('@deepseek-ai/dsh-subagent-codex')
    expect(manifest.dependencies).not.toHaveProperty('@deepseek-ai/dsh-subagent-claude-code')
    expect(manifest.dependencies).toHaveProperty('@deepseek-ai/dsh-web-fetch-http')
    expect(manifest.dependencies).toHaveProperty('@deepseek-ai/dsh-web-deepseek-api')
    expect(manifest.dependencies).toHaveProperty('@deepseek-ai/dsh-web-search-deepseek')
    expect(manifest.dependencies).toHaveProperty('@deepseek-ai/dsh-web-search-keyless')
  })

  it('turns every DeepSeek, telemetry, and China-mirror channel off in the privacy layer that follows the base insert', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const privacy = parseEntryYaml(readFileSync(resolve(root, 'cordis.privacy.patch.yml'), 'utf8')) as Array<{
      id?: string
      disabled?: unknown
      config?: Record<string, unknown>
    }>
    // Each entry addresses one base row by id; the loader applies them after
    // the base insert, so the row keeps its base configuration except for the
    // keys overridden here.
    expect(privacy).toEqual([
      { id: 'deepseek-llm-api-extensions', disabled: true },
      { id: 'session-log-deepseek', disabled: true },
      { id: 'plugin-package-inventory-deepseek', disabled: true },
      { id: 'session-telemetry-otel', disabled: true },
      { id: 'otel', disabled: true },
      { id: 'deepseek-account', disabled: true },
      { id: 'deepseek-auth', disabled: true },
      { id: 'llm-deepseek', disabled: true },
      { id: 'llm-deepseek-account', disabled: true },
      { id: 'web-search-deepseek', disabled: true },
      { id: 'web-deepseek-api', disabled: true },
      { id: 'upstream-skills', disabled: true },
      {
        id: 'plugin-manager',
        config: {
          fallbackRegistries: [],
          detailNpmFileSources: [],
        },
      },
      {
        id: 'llm-pi-ai',
        config: {
          excludedCatalogProviders: [
            'deepseek',
            'ant-ling',
            'kimi-coding',
            'minimax',
            'minimax-cn',
            'moonshotai',
            'moonshotai-cn',
            'qwen-token-plan',
            'qwen-token-plan-cn',
            'qwen-token-plan-individual',
            'qwen-token-plan-individual-cn',
            'xiaomi',
            'xiaomi-token-plan-ams',
            'xiaomi-token-plan-cn',
            'xiaomi-token-plan-sgp',
            'zai',
            'zai-coding-cn',
          ],
        },
      },
      { id: 'agent-default-model', config: { provider: '', model: '' } },
      { id: 'auxiliary-model', config: { candidates: [] } },
      { id: 'web', config: { searchProvider: 'duckduckgo', fetchProvider: 'http' } },
      { insert: [{ id: 'web-search-keyless', name: '@deepseek-ai/dsh-web-search-keyless' }] },
    ])
    // Every row the privacy layer names must exist in the base insert, or the
    // loader would report "entry not found" and skip the override.
    const base = parseEntryYaml(readFileSync(resolve(root, 'cordis.patch.yml'), 'utf8')) as Array<{
      insert?: { id?: string }[]
    }>
    const baseIds = new Set(base.flatMap(patch => patch.insert ?? []).map(row => row.id))
    for (const { id } of privacy) if (id !== undefined) expect(baseIds.has(id)).toBe(true)
  })

  it('keeps each auxiliary task preference when separate bundles override different rows', () => {
    const base = parseEntryYaml(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')) as PatchOptions[]
    const title = { model: 'primary', reasoningEffort: 'off' }
    const translation = { model: { provider: 'translator', model: 'small' } }
    const shared = { model: 'automatic', reasoningEffort: 'low' }
    const { data: entries } = applyEntryPatches([], [
      ...base,
      { id: 'auxiliary-model-session-title', config: title },
      { id: 'auxiliary-model-translation', config: translation },
      { id: 'auxiliary-model', config: shared },
    ])
    const row = (id: string) => entries.find(entry => entry.id === id)
    expect(row('auxiliary-model')?.config).toEqual(shared)
    const name = '@deepseek-ai/dsh-auxiliary-model/slot'
    expect(row('auxiliary-model-session-title')).toMatchObject({ name, config: title })
    expect(row('auxiliary-model-translation')).toMatchObject({ name, config: translation })
    expect(row('auxiliary-model-timeline-report')?.name).toBe(name)
    expect(row('auxiliary-model-auto-review')?.name).toBe(name)
  })

  it('gates each shell stack by platform with a symmetric disabled expression', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const parsed = parseEntryYaml(readFileSync(resolve(root, 'cordis.patch.yml'), 'utf8'))
    if (!Array.isArray(parsed)) throw new TypeError('base patch must parse to a patch list')
    const rows = parsed.flatMap((patch): Record<string, unknown>[] =>
      typeof patch === 'object' && patch !== null
        ? (patch as { insert?: Record<string, unknown>[] }).insert ?? []
        : [],
    )
    // Symmetric gating: each stack's executor and tool rows carry the same
    // platform fact, inverted between the bash and pwsh twins, so exactly one
    // shell stack mounts per host. Evaluate with a platform-scoped context
    // (the `with` scope shadows the global `process`) so both outcomes pin on
    // every host.
    for (const [id, win32, linux] of [
      ['bash-sandbox', true, false],
      ['tool-bash', true, false],
      ['pwsh-sandbox', false, true],
      ['tool-pwsh', false, true],
    ] as const) {
      const row = rows.find(candidate => candidate.id === id)
      if (row === undefined) throw new Error(`base patch must mount ${id}`)
      const expression = (row.disabled as { __jsExpr?: string } | undefined)?.__jsExpr
      if (expression === undefined) throw new Error(`${id} must gate on a !!js disabled expression`)
      expect(Boolean(evaluate({ process: { platform: 'win32' } }, expression)), `${id} on win32`).toBe(win32)
      expect(Boolean(evaluate({ process: { platform: 'linux' } }, expression)), `${id} on linux`).toBe(linux)
    }
    // The platform layer folded into these rows: no separate patch file ships.
    expect(existsSync(resolve(root, 'windows.cordis.patch.yml'))).toBe(false)
  })
})
