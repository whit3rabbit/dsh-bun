/** A scripted Host: the settings document, key store, and model directory the page talks to. */

import { Context } from '@deepseek-ai/cordis'
import type { LlmConfigurableProvider, SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { vi } from 'vitest'
import type { EndpointsFace } from '../src/client/index.ts'
import { apply, inject } from '../src/client/index.ts'

type Profile = Record<string, JsonValue> & { displayName?: string }

/** A successful Remote answer. */
export function ok<T>(value: T): { ok: true; value: T } { return { ok: true, value } }

/**
 * A refused Remote answer.
 * @param code - error code.
 * @param message - error text.
 */
export function refuse(code: string, message: string) {
  return { ok: false as const, error: new RemoteError(code as never, message, {} as never) }
}

type Offer = NonNullable<LlmConfigurableProvider['offer']>

const CATALOG = {
  openrouter: [{ id: 'installed/old', name: 'Old', contextWindow: 64_000, maxTokens: 8000 }],
  openai: [{ id: 'gpt-x', name: 'GPT X', contextWindow: 400_000, maxTokens: 100_000 }],
  anthropic: [{ id: 'claude-x', name: 'Claude X', contextWindow: 200_000, maxTokens: 64_000 }],
}

/**
 * Mount the plugin against a Host holding the given endpoints.
 * @param initial - stored endpoints, keys, default model, and whether settings are writable.
 */
export async function mount(initial: {
  profiles?: Record<string, Profile>
  keys?: string[]
  defaultModel?: { provider: string; model: string }
  writable?: boolean
  /** What plugins offer, by provider id. */
  offers?: Record<string, Offer>
  /** Auxiliary model setting; null leaves the service out of the profile. */
  auxiliary?: Record<string, JsonValue> | null
  /** What the automatic auxiliary choice resolves to. */
  auxiliaryAutomatic?: { provider: string; model: string } | 'primary' | null
} = {}) {
  const profiles: Record<string, Profile> = structuredClone(initial.profiles ?? {})
  const keys = new Set(initial.keys ?? [])
  const selection: Record<string, JsonValue> = { provider: '', model: '', ...initial.defaultModel }
  const auxiliary: Record<string, JsonValue> = { model: 'automatic', ...initial.auxiliary }
  const roots: Record<string, Record<string, JsonValue>> = {
    'llm-pi-ai': { providers: profiles }, 'agent-default-model': selection, 'auxiliary-model': auxiliary,
  }
  const revisions: Record<string, number> = { 'llm-pi-ai': 1, 'agent-default-model': 1, 'auxiliary-model': 1 }
  const view = (ns: string): SettingsNamespaceView => {
    const value = structuredClone(roots[ns]!)
    return { ns, schema: {}, value, user: value, base: {}, applies: 'live', secrets: [], revision: revisions[ns] } as never
  }
  const offered = () => Object.entries(profiles).map(([id, profile]) => ({
    id,
    name: profile.displayName ?? id,
    models: ((profile['models'] ?? CATALOG[id as 'openai'] ?? []) as { id: string; name?: string }[])
      .map(model => ({ id: model.id, name: model.name ?? model.id })),
  }))
  const calls = {
    describeKeys: vi.fn((refs: string[]) => {
      return Promise.resolve(ok(Object.fromEntries(refs.map(ref => [ref, { configured: keys.has(ref), writable: true }]))))
    }),
    setKey: vi.fn((ref: string, _value: string) => { keys.add(ref); return Promise.resolve(ok(undefined)) }),
    unsetKey: vi.fn((ref: string) => { keys.delete(ref); return Promise.resolve(ok(undefined)) }),
    directory: vi.fn(() => Promise.resolve(ok([...new Set([
      'openai', 'anthropic', ...Object.keys(profiles), ...Object.keys(initial.offers ?? {}),
    ])].map((provider): LlmConfigurableProvider => ({
      provider,
      displayName: profiles[provider]?.displayName ?? initial.offers?.[provider]?.displayName ?? provider,
      settingsNs: 'llm-pi-ai',
      settingsPath: ['providers', provider],
      declared: !(provider in CATALOG),
      ...provider === 'openrouter' ? { liveListing: true } : {},
      ...initial.offers?.[provider] === undefined ? {} : { offer: initial.offers[provider] },
    }))))),
    discover: vi.fn((_adapter: string, request: { provider?: string; baseURL?: string }) => Promise.resolve(ok(
      request.baseURL === undefined ? CATALOG[request.provider as 'openai'] : [{ id: 'local-1' }, { id: 'vendor/gpt-x' }],
    ))),
    describeSettings: vi.fn(() => Promise.resolve(ok({
      writable: initial.writable ?? true, hasDocument: true, namespaces: Object.keys(roots)
        .filter(ns => ns !== 'auxiliary-model' || initial.auxiliary !== null).map(view),
    }))),
    mutate: vi.fn((ns: string, ops: readonly SettingsPathOpView[], _expected?: number) => {
      for (const op of ops) {
        let target = roots[ns]!
        for (const step of op.path.slice(0, -1)) target = (target[step] ??= {}) as Record<string, JsonValue>
        const last = op.path.at(-1)!
        if (op.op === 'set') target[last] = op.value
        else Reflect.deleteProperty(target, last)
      }
      revisions[ns]! += 1
      return Promise.resolve(ok(view(ns)))
    }),
    catalog: vi.fn(() => Promise.resolve(ok({ default: { ...selection }, routableProviders: [], groups: offered(), failures: [],
      ...initial.auxiliary === null ? {} : { auxiliaryAutomatic: initial.auxiliaryAutomatic ?? 'primary' },
    }))),
  }
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  const remote = new TestRemote(ctx, {
    credentials: { describe: calls.describeKeys, set: calls.setKey, unset: calls.unsetKey },
    llm: { listConfigurableProviders: calls.directory, discoverModels: calls.discover },
    settings: { describe: calls.describeSettings, mutate: calls.mutate },
    models: { catalog: calls.catalog },
  })
  await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({ name: 'root', children: {
    'settings.section': { kind: 'list', scope: 'root' }, 'settings.onboarding': { kind: 'list', scope: 'root' },
  } } as never, () => null)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  const entry = slots.entries('settings.section').find(candidate => candidate.options.id === 'models')!
  const face = (entry.inject as () => Record<string, unknown>)() as Record<string, unknown> & EndpointsFace
  const { actions, hooks: { endpoints: store } } = face
  /** Open the page and wait for its first read. */
  const open = async (): Promise<void> => {
    actions.load()
    await vi.waitFor(() => { if (store.getSnapshot().status !== 'ready') throw new Error(store.getSnapshot().status) })
  }
  return { ctx, slots, fiber, entry, remote, actions, store, calls, profiles, keys, selection, auxiliary, open }
}
