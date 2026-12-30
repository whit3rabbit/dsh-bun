import { describe, expect, it } from 'vitest'
import { GlabTimeoutError } from '../src/glab.ts'
import type { GlabOutput } from '../src/glab.ts'
import { GitLabProvider } from '../src/provider.ts'
import { app, fakeGlab, HOST, json, merge, output, pathOf } from './fixtures.ts'

const signal = new AbortController().signal
const request = { head: 'topic', base: 'main', title: '--title "$(x)"', body: 'Why\n`it`', draft: false }
const limits = {
  maxOutputBytes: 8_000_000, maxReviewThreads: 1000, maxCommits: 250, statusBatchSize: 2, maxConcurrentRequests: 2,
  maxCachedVersionBytes: 1_000_000,
}

/** The answer of a head branch lookup that finds these open merge requests. */
function heads(...numbers: readonly number[]): GlabOutput {
  return json(numbers.map(iid => ({ iid, source_project_id: 1, target_project_id: 1 })))
}

/** A provider whose head lookups and creations answer from these lists in order. */
function scripted(lookups: GlabOutput[], creations: (GlabOutput | Error)[]) {
  const glab = fakeGlab((path, { args }) => {
    if (args.includes('POST')) {
      const answer = creations.shift()
      if (answer === undefined || answer instanceof Error) throw answer ?? new Error('unexpected creation')
      return answer
    }
    return path.includes('merge_requests') ? lookups.shift() ?? heads() : json({ default_branch: 'main' })
  })
  const subject = new GitLabProvider(glab.run, [HOST], limits)
  return { subject, create: () => subject.actions.create(app, request, signal), posts: () => glab.calls.filter(call => call.args.includes('POST')) }
}

describe('GitLab merge request creation', () => {
  it('sends the request as JSON on standard input', async () => {
    const { create, posts } = scripted([], [json({ iid: 12 })])
    await expect(create()).resolves.toEqual({ ok: true, ref: merge(12), existing: false })
    expect(posts()).toHaveLength(1)
    expect(pathOf(posts()[0]?.args ?? [])).toBe('projects/group%2Fsub%2Fapp/merge_requests')
    expect(posts()[0]?.args.join(' ')).not.toContain('$(x)')
    expect(JSON.parse(posts()[0]?.input ?? '')).toEqual({
      source_branch: 'topic', target_branch: 'main', title: request.title, description: request.body,
    })
  })

  it('marks a draft in the title', async () => {
    const { subject, posts } = scripted([], [json({ iid: 12 })])
    await subject.actions.create(app, { ...request, title: 'Add it', draft: true }, signal)
    expect(JSON.parse(posts()[0]?.input ?? '')).toMatchObject({ title: 'Draft: Add it' })
  })

  it('returns the open merge request of the branch, also when another process opened it meanwhile', async () => {
    const open = scripted([heads(7)], [])
    await expect(open.create()).resolves.toEqual({ ok: true, ref: merge(7), existing: true })
    expect(open.posts()).toEqual([])
    const raced = scripted([heads(), heads(8)], [output('{"message":["Another open merge request already exists"]}', 1, 'glab: 409 Conflict (HTTP 409)')])
    await expect(raced.create()).resolves.toEqual({ ok: true, ref: merge(8), existing: true })
    expect(raced.posts()).toHaveLength(1)
  })

  it.each([
    [output('{}', 1, 'glab: 400 Bad Request (HTTP 400)'), 'failed'],
    [output('{}', 1, 'glab: 401 Unauthorized (HTTP 401)'), 'unauthenticated'],
    [output('{}', 1, 'glab: 502 Bad Gateway (HTTP 502)'), 'unknown'],
    [json({}), 'unknown'],
    [new GlabTimeoutError('glab api timed out'), 'unknown'],
  ])('reports %o as %s and never repeats the creation', async (answer, code) => {
    const { create, posts } = scripted([], [answer])
    await expect(create()).resolves.toMatchObject({ ok: false, code })
    expect(posts()).toHaveLength(1)
  })

  it('refuses a host it does not serve', async () => {
    const { subject, posts } = scripted([], [])
    await expect(subject.actions.create({ ...app, host: 'evil.test' }, request, signal)).resolves.toMatchObject({ ok: false, code: 'failed' })
    expect(posts()).toEqual([])
  })
})
