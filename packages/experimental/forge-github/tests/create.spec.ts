import { describe, expect, it } from 'vitest'
import { GhMissingError, GhTimeoutError } from '../src/gh.ts'
import type { GhOutput } from '../src/gh.ts'
import { GitHubProvider } from '../src/provider.ts'
import { demo, pull } from './fixtures.ts'
import type { GhCall } from './fixtures.ts'

const signal = new AbortController().signal
const request = { head: 'topic', base: 'main', title: '--title "$(x)"', body: 'Why\n`it`', draft: true }
const limits = {
  maxOutputBytes: 8_388_608, maxReviewThreads: 1_000, snapshotBatchSize: 8, briefBatchSize: 50, maxCommits: 250, maxViewedFiles: 3_000,
  maxViewerItems: 50,
}

/** The answer of a head branch lookup that finds these open pull requests. */
function heads(...numbers: readonly number[]): GhOutput {
  return ok({ data: { repository: {
    defaultBranchRef: { name: 'main' },
    pullRequests: { nodes: numbers.map(number => ({ number, isCrossRepository: false, headRepository: { nameWithOwner: 'octo/demo' } })) },
  } } })
}

function ok(body: unknown): GhOutput {
  return { exitCode: 0, stdout: JSON.stringify(body), stderr: '' }
}

function refused(stderr: string, body: unknown = {}): GhOutput {
  return { exitCode: 1, stdout: JSON.stringify(body), stderr }
}

/** A provider whose head lookups and creations answer from these lists in order. */
function scripted(lookups: GhOutput[], creations: (GhOutput | Error)[]) {
  const posts: GhCall[] = []
  const subject = new GitHubProvider(async (args, _signal, input) => {
    if (args[1] === 'graphql') return lookups.shift() ?? heads()
    posts.push({ args, input })
    const answer = creations.shift()
    if (answer === undefined || answer instanceof Error) throw answer ?? new Error('unexpected creation')
    return answer
  }, ['github.com'], limits)
  return { create: () => subject.actions.create(demo, request, signal), subject, posts }
}

describe('GitHub pull request creation', () => {
  it('sends the request as JSON on standard input', async () => {
    const { create, posts } = scripted([heads()], [ok({ number: 12 })])
    await expect(create()).resolves.toEqual({ ok: true, ref: pull(12), existing: false })
    expect(posts).toEqual([{
      args: ['api', '--hostname', 'github.com', '--method', 'POST', 'repos/octo/demo/pulls', '--input', '-'],
      input: JSON.stringify({ title: request.title, body: request.body, head: 'topic', base: 'main', draft: true }),
    }])
  })

  it('returns the open pull request of the branch without creating one', async () => {
    const { create, posts } = scripted([heads(7)], [])
    await expect(create()).resolves.toEqual({ ok: true, ref: pull(7), existing: true })
    expect(posts).toEqual([])
  })

  it('returns the pull request another process opened meanwhile', async () => {
    const { create, posts } = scripted([heads(), heads(8)], [refused('gh: Validation Failed (HTTP 422)')])
    await expect(create()).resolves.toEqual({ ok: true, ref: pull(8), existing: true })
    expect(posts).toHaveLength(1)
  })

  it('creates nothing when the lookup fails', async () => {
    const { create, posts } = scripted([refused('To get started with GitHub CLI, please run:  gh auth login', '')], [])
    await expect(create()).resolves.toMatchObject({ ok: false, code: 'unauthenticated' })
    expect(posts).toEqual([])
  })

  it('names GitHub\'s reasons for a refused field', async () => {
    const { create } = scripted([], [refused('gh: Validation Failed (HTTP 422)', {
      message: 'Validation Failed', errors: [{ message: 'No commits between main and topic' }, { field: 'base', code: 'invalid' }],
    })])
    await expect(create()).resolves.toEqual({
      ok: false, code: 'failed', message: 'Validation Failed: No commits between main and topic; base is invalid',
    })
  })

  it.each([
    [refused('gh: Not Found (HTTP 404)'), 'failed'],
    [refused('gh: Bad credentials (HTTP 401)'), 'unauthenticated'],
    [refused('gh: Server Error (HTTP 502)'), 'unknown'],
    [ok({}), 'unknown'],
    [new GhTimeoutError('gh api timed out'), 'unknown'],
    [new GhMissingError('gh was not found'), 'failed'],
  ])('reports %o as %s and never repeats the creation', async (answer, code) => {
    const { create, posts } = scripted([], [answer])
    await expect(create()).resolves.toMatchObject({ ok: false, code })
    expect(posts).toHaveLength(1)
  })

  it('refuses a host it does not serve and a repository name that is no path segment', async () => {
    const { subject, posts } = scripted([], [])
    await expect(subject.actions.create({ ...demo, host: 'evil.test' }, request, signal)).resolves.toMatchObject({ ok: false, code: 'failed' })
    await expect(subject.actions.create({ ...demo, name: '../x' }, request, signal)).rejects.toMatchObject({ code: 'FORGE_INVALID_ARGUMENT' })
    expect(posts).toEqual([])
  })
})
