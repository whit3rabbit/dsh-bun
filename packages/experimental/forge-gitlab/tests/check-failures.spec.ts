import { describe, expect, it } from 'vitest'
import { GitLabProvider } from '../src/provider.ts'
import { fakeGlab, HOST, json, merge, output, sha } from './fixtures.ts'
import { job, mergeRequestNode, PIPELINE } from './status.spec.ts'

const signal = new AbortController().signal

describe('GitLab check failures', () => {
  it('reads the end of each failed job\'s log, and keeps the others when one is gone', async () => {
    const nodes = [
      job('11', 'FAILED'), job('12', 'SUCCESS'), job('13', 'FAILED'), job('14', 'FAILED', { allowFailure: true }),
      job('15', 'FAILED', { webPath: null }),
    ]
    const node = mergeRequestNode({
      headPipeline: {
        id: PIPELINE, status: 'FAILED', userPermissions: { updatePipeline: true },
        jobs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes },
      },
    })
    const glab = fakeGlab((path) => {
      if (path === 'graphql') {
        return json({ data: { currentUser: { username: 'lin' }, m0: { mergeRequestsFfOnlyEnabled: false, mergeRequest: node } } })
      }
      if (path.endsWith('/jobs/11/trace')) return output('2026-11-10T08:01:00.123456Z 00O $ make\nERROR: Job failed: exit code 1\n')
      return path.endsWith('/trace') ? output('', 1, 'glab: 404 Not Found (HTTP 404)') : json([])
    })
    const subject = new GitLabProvider(glab.run, [HOST], {
      maxOutputBytes: 8_000_000, maxReviewThreads: 1000, maxCommits: 250, statusBatchSize: 2, maxConcurrentRequests: 1,
      maxCachedVersionBytes: 1_000_000,
    })

    await expect(subject.status.fetchCheckFailures(merge(6), signal)).resolves.toMatchObject({
      headSha: sha('a'), truncated: false,
      failures: [
        { check: { name: '11' }, annotations: [], log: { text: '$ make\nERROR: Job failed: exit code 1', truncated: false }, logFailure: null },
        { check: { name: '13' }, log: null, logFailure: { code: 'not-found' } },
        { check: { name: '15' }, log: null, logFailure: null },
      ],
    })
    expect(glab.calls.filter(call => call.args.at(-1)?.endsWith('/trace'))).toHaveLength(2)
  })
})
