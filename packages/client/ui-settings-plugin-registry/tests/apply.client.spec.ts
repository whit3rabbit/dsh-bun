/** The page appears with the plugin manager's settings and leaves with them. */

import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import { apply, inject } from '../src/client/index.ts'
import { en, zh } from '../src/client/locales.ts'
import { apply as hostApply } from '../src/index.ts'

const describing = (served: string[], revision: number) => ({
  ok: true,
  value: {
    writable: true, hasDocument: true,
    namespaces: served.map(ns => ({ ns, schema: {}, value: {}, applies: 'live', secrets: [], revision })),
  },
})

it('follows the plugin manager namespace, in the active language, and leaves nothing behind', async () => {
  expect(hostApply).not.toThrow()
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  const describeSettings = vi.fn(() => Promise.resolve(describing(['shell'], 0)))
  const remote = new TestRemote(ctx, { settings: { describe: describeSettings } })
  await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({ name: 'root', children: { 'plugins.item': { kind: 'list', scope: 'root' } } } as never, () => null)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  await vi.waitFor(() => { expect(describeSettings).toHaveBeenCalled() })
  expect(slots.entries('plugins.item')).toHaveLength(0)

  describeSettings.mockResolvedValue(describing(['plugin-manager'], 1))
  remote.emit('settings/document-updated', ['plugin-manager', 1])
  await vi.waitFor(() => { expect(slots.entries('plugins.item')).toHaveLength(1) })
  const entry = slots.entries('plugins.item')[0]!
  locale.setLocale('en')
  expect(resolveSlotLabel(entry.options.label)).toBe(en.title)
  locale.setLocale('zh')
  expect(resolveSlotLabel(entry.options.label)).toBe(zh.title)
  expect((entry.inject as () => object)()).toHaveProperty('hooks.pluginRegistry')

  await fiber.dispose()
  expect(slots.entries('plugins.item')).toHaveLength(0)
})
