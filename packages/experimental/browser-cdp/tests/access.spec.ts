import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import { describe, expect, it, vi } from 'vitest'
import { requestSiteAccess } from '../src/access.ts'
import { SitePolicy, type SitePolicySettings } from '../src/policy.ts'
import { SITE_ACCESS_QUESTION } from '../src/types.ts'

const PUBLIC = '93.184.215.14'
const OPEN_SETTINGS: SitePolicySettings = { localOnly: false, allowLoopbackWithoutPrompt: true, allowedOrigins: [], blockedOrigins: [] }
const agent = { id: 'agent' } as Agent

interface Setup {
  answer?: string | Error
  settings?: Partial<SitePolicySettings>
  addresses?: string[]
  /** Fail this many writes as if another edit came first. */
  conflicts?: number
  saved?: boolean
}

function setup({ answer, settings = {}, addresses = [PUBLIC], conflicts = 0, saved = true }: Setup = {}) {
  const lists = { ...OPEN_SETTINGS, ...settings }
  const policy = new SitePolicy(() => lists, () => ({ port: 4100, hosts: [] }), () => [])
  const ask = vi.fn(async (_request: { questions: { detail: string; options: { label: string }[]; intent: unknown }[] }) => {
    if (answer instanceof Error) throw answer
    return { answers: [{ id: SITE_ACCESS_QUESTION, selected: answer === undefined ? [] : [answer] }] }
  })
  let revision = 1
  const mutate = vi.fn(async (_ns: string, ops: { path: string[]; value: string[] }[], expected: number) => {
    if (conflicts-- > 0) {
      revision++
      throw Object.assign(new Error('changed'), { name: 'SettingsConflictError' })
    }
    expect(expected).toBe(revision)
    for (const op of ops) Object.assign(lists, { [op.path[0] as string]: op.value })
  })
  const ctx = new Context()
  ctx.provide('userQuestions', { ask } as never)
  if (saved) ctx.provide('settings', { writable: true, describe: () => [{ ns: 'browser', revision, value: lists }], mutate } as never)
  const request = (url: string, reason?: string) => requestSiteAccess(
    ctx, { timeoutMs: 1_000, entryId: 'browser', resolve: async () => addresses }, { agent, policy, url, reason, signal: new AbortController().signal })
  const opens = (url: string) => policy.admitNavigation(new URL(url)) === undefined
  const question = () => {
    const item = ask.mock.calls[0]?.[0].questions[0]
    if (item === undefined) throw new Error('nothing was asked')
    return item
  }
  return { policy, ask, mutate, lists, request, opens, question }
}

describe('requestSiteAccess', () => {
  it('allows a public site for the Session', async () => {
    const { request, opens, question, mutate, ask } = setup({ answer: 'Allow for this session' })
    await expect(request('https://example.com/a?b', 'to  read\nthe docs')).resolves.toBe('https://example.com')
    expect(opens('https://example.com/')).toBe(true)
    expect(mutate).not.toHaveBeenCalled()
    expect(question().detail).toContain('The agent\'s reason: “to read the docs”')
    expect(question().detail).not.toContain('your computer')
    expect(question().options).toHaveLength(4)
    await request('https://example.com/again')
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('does not ask for a site on this computer that opens by itself', async () => {
    const { request, ask } = setup({ settings: { localOnly: true } })
    for (const url of ['http://localhost:3000/', 'http://app.localhost:3000/', 'http://[::1]:3000/']) {
      await expect(request(url)).resolves.toBe(new URL(url).origin)
    }
    expect(ask).not.toHaveBeenCalled()
    const asking = setup({ answer: 'Allow for this session', settings: { allowLoopbackWithoutPrompt: false } })
    await asking.request('http://localhost:3000/')
    expect(asking.question().detail).toContain('on your computer')
  })

  it('saves a lasting answer, again after a conflicting edit', async () => {
    const allowed = setup({ answer: 'Always allow', conflicts: 2, settings: { allowedOrigins: ['https://a.test'] } })
    await allowed.request('https://example.com/')
    expect(allowed.lists.allowedOrigins).toEqual(['https://a.test', 'https://example.com'])
    const refused = setup({ answer: 'Always deny' })
    await expect(refused.request('https://example.com/')).rejects.toMatchObject({ code: 'ACCESS_DENIED' })
    expect(refused.lists.blockedOrigins).toEqual(['https://example.com'])
    const failing = setup({ answer: 'Always allow', conflicts: 9 })
    await expect(failing.request('https://example.com/')).rejects.toThrow('changed')
    expect(failing.opens('https://example.com/')).toBe(false)
  })

  it('names the local address behind a site and never saves such a name', async () => {
    const { request, question, policy } = setup({ answer: 'Allow for this session', addresses: ['10.0.0.7'] })
    await request('http://intranet.test:8080/')
    expect(question().detail).toMatch(/on your computer or its network \(10\.0\.0\.7\)/u)
    expect(question().options).toHaveLength(2)
    expect(policy.checkAddress('intranet.test', 8080, ['10.0.0.7'])).toBeUndefined()
  })

  it('asks again when a name allowed as public leads to a local address', async () => {
    const { request, ask, opens } = setup({ answer: 'Allow for this session', addresses: ['10.0.0.7'], settings: { allowedOrigins: ['http://intranet.test'] } })
    expect(opens('http://intranet.test/')).toBe(true)
    await request('http://intranet.test/')
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('does not ask for sites that open anyway or never', async () => {
    const { request, ask } = setup({ settings: { blockedOrigins: ['bad.test'] } })
    await expect(request('http://localhost:3000/')).resolves.toBe('http://localhost:3000')
    await expect(request('http://localhost:4100/')).rejects.toMatchObject({ code: 'DSH_ORIGIN_BLOCKED' })
    await expect(request('https://bad.test/')).rejects.toMatchObject({ code: 'ORIGIN_BLOCKED' })
    await expect(setup({ settings: { localOnly: true } }).request('https://example.com/')).rejects.toMatchObject({ code: 'LOCAL_ONLY_BLOCKED' })
    expect(ask).not.toHaveBeenCalled()
  })

  it.each([
    ['Deny', /did not allow/u], [undefined, /did not allow/u],
    [new UserQuestionError('x', 'ASK_CANCELLED'), /did not allow/u], [new UserQuestionError('x', 'ASK_TIMED_OUT'), /in time/u],
    [new UserQuestionError('x', 'DELEGATED_CALLER'), /delegated task/u], [new UserQuestionError('x', 'NO_ANSWERER'), /could not be asked/u],
  ])('fails closed on %s', async (answer, message) => {
    const { request, opens } = setup(answer === undefined ? {} : { answer })
    await expect(request('https://example.com/')).rejects.toMatchObject({ code: 'ACCESS_DENIED', message: expect.stringMatching(message) as string })
    expect(opens('https://example.com/')).toBe(false)
  })

  it('keeps a block that was added while the question was open', async () => {
    const subject = setup({ answer: 'Allow for this session' })
    subject.ask.mockImplementationOnce(async () => {
      Object.assign(subject.lists, { blockedOrigins: ['example.com'] })
      return { answers: [{ id: SITE_ACCESS_QUESTION, selected: ['Allow for this session'] }] }
    })
    await expect(subject.request('https://example.com/')).rejects.toMatchObject({ code: 'ORIGIN_BLOCKED' })
  })

  it('offers only this Session where nothing can be saved, and refuses where nobody can be asked', async () => {
    const { request, question } = setup({ answer: 'Allow for this session', saved: false })
    await request('https://example.com/')
    expect(question().options).toHaveLength(2)
    const policy = new SitePolicy(() => OPEN_SETTINGS, () => ({ port: undefined, hosts: [] }), () => [])
    await expect(requestSiteAccess(new Context(), { timeoutMs: 1, entryId: undefined, resolve: async () => [PUBLIC] },
      { agent, policy, url: 'https://example.com/', signal: new AbortController().signal })).rejects.toThrow(/Nobody can be asked/u)
  })
})
