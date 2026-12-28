import { expect, it, vi } from 'vitest'
import { findBrowser } from '../src/executable.ts'
import * as Provider from '../src/index.ts'
import { mountTools } from './mounted-tools.ts'

vi.mock('../src/executable.ts', async original => ({ ...await original<typeof import('../src/executable.ts')>(), findBrowser: vi.fn(async () => { throw new Error('none installed') }) }))

it('offers the tools only while a browser can be started', async () => {
  const installed = vi.mocked(findBrowser).mockRejectedValue(new Error('none installed'))
  const { ctx } = await mountTools()
  const changed = (field: string) => { ctx.emit('loader/volatile-update', [[field]]) }
  const guidance = () => ctx.systemPrompt.assemble().then(({ sections }) => sections.some(({ name }) => name === 'browser-use:browser-cdp'))
  const provider = ctx.plugin(Provider, {})
  await provider
  expect(ctx.tools.getAll()).toEqual([])
  expect(await guidance()).toBe(false)
  expect(ctx.browserUse.providerName).toBe('browser-cdp')

  installed.mockResolvedValue('/opt/chrome')
  changed('localOnly')
  expect(ctx.tools.getAll()).toEqual([])
  changed('executablePath')
  await expect.poll(() => ctx.tools.getAll().length).toBe(14)
  expect(await guidance()).toBe(true)

  installed.mockRejectedValue(new Error('removed'))
  changed('cdpEndpoint')
  await expect.poll(() => ctx.tools.getAll().length).toBe(0)

  installed.mockResolvedValue('/opt/chrome')
  changed('executablePath')
  await provider.dispose()
  expect(ctx.tools.getAll()).toEqual([])
  expect(ctx.browserUse.providerName).toBeUndefined()
})

it.each([{ executablePath: '/no-browser' }, { cdpEndpoint: 'http://127.0.0.1:9' }])('keeps the tools for a browser the settings name: %j', async (config) => {
  vi.mocked(findBrowser).mockRejectedValue(new Error('not usable'))
  const { ctx } = await mountTools()
  await ctx.plugin(Provider, config)
  expect(ctx.tools.getAll()).toHaveLength(14)
})
