import { describe, expect, it } from 'vitest'
import type { GhOutput } from '../src/gh.ts'
import { GitHubProvider } from '../src/provider.ts'
import { checkRun, pull, pullRequestNode, repositorySettings, statusContext } from './fixtures.ts'

const signal = new AbortController().signal
const limits = {
  maxOutputBytes: 8_388_608, maxReviewThreads: 1_000, snapshotBatchSize: 8, briefBatchSize: 50, maxCommits: 250, maxViewedFiles: 3_000,
  maxViewerItems: 50,
}

function ok(stdout: unknown): GhOutput {
  return { exitCode: 0, stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout), stderr: '' }
}

const missing: GhOutput = { exitCode: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }

/** A provider whose pull request has these checks, and whose REST paths below the repository answer from `rest`. */
function scripted(contexts: unknown[], rest: Readonly<Record<string, GhOutput>>) {
  const paths: string[] = []
  const subject = new GitHubProvider(async (args) => {
    if (args[1] === 'graphql') {
      return ok({ data: { r0: { ...repositorySettings(), p0: pullRequestNode(3, {}, contexts, 'FAILURE') } } })
    }
    const path = (args.at(-1) ?? '').replace('repos/octo/demo/', '')
    paths.push(path)
    return rest[path] ?? missing
  }, ['github.com'], limits)
  return { read: () => subject.status.fetchCheckFailures(pull(3), signal), paths }
}

/** One annotation as GitHub returns it. */
function annotation(level: string, message: string): Record<string, unknown> {
  return { path: 'src/a.ts', start_line: 4, annotation_level: level, title: '', message }
}

describe('GitHub check failures', () => {
  it('reads annotations and the log of failed Actions jobs only', async () => {
    const { read, paths } = scripted([checkRun('11', 'COMPLETED', 'FAILURE'), checkRun('12', 'COMPLETED', 'SUCCESS')], {
      'check-runs/11/annotations?per_page=100': ok([annotation('warning', 'old'), annotation('failure', 'broken')]),
      'actions/jobs/11/logs': ok('2026-10-09T01:00:00.0000000Z expected 1\n2026-10-09T01:00:01.0000000Z ##[error]exit 1\n'),
    })
    await expect(read()).resolves.toMatchObject({
      headSha: 'f'.repeat(40), truncated: false,
      failures: [{
        check: { name: '11' }, annotationsTruncated: false, logFailure: null,
        annotations: [{ path: 'src/a.ts', line: 4, title: null, message: 'broken' }, { message: 'old' }],
        log: { text: 'expected 1\n##[error]exit 1', truncated: false },
      }],
    })
    expect(paths.toSorted()).toEqual(['actions/jobs/11/logs', 'check-runs/11/annotations?per_page=100'])
  })

  it('keeps the other parts when one log is gone', async () => {
    const { read } = scripted([checkRun('11', 'COMPLETED', 'FAILURE'), checkRun('12', 'COMPLETED', 'FAILURE')], {
      'actions/jobs/12/logs': ok('boom'),
    })
    await expect(read()).resolves.toMatchObject({ failures: [
      { check: { name: '11' }, annotations: [], log: null, logFailure: { code: 'not-found' } },
      { check: { name: '12' }, log: { text: 'boom' }, logFailure: null },
    ] })
  })

  it('finds the annotations of another app\'s check run by its name and address, and has nothing for a commit status', async () => {
    const other = { ...checkRun('lint', 'COMPLETED', 'FAILURE', null), detailsUrl: 'https://ci.test/9' }
    const { read, paths } = scripted([other, statusContext('legacy', 'FAILURE')], {
      [`commits/${'f'.repeat(40)}/check-runs?filter=latest&per_page=100`]: ok({ check_runs: [{ id: 90, name: 'lint', details_url: 'https://ci.test/9' }] }),
      'check-runs/90/annotations?per_page=100': ok([annotation('failure', 'unused')]),
    })
    await expect(read()).resolves.toMatchObject({ failures: [
      { check: { name: 'lint' }, annotations: [{ message: 'unused' }], log: null, logFailure: null },
      { check: { name: 'legacy' }, annotations: [], log: null, logFailure: null },
    ] })
    expect(paths).toHaveLength(2)
  })

  it('bounds the checks and annotations it returns', async () => {
    const failed = Array.from({ length: 9 }, (_, index) => checkRun(String(index + 1), 'COMPLETED', 'FAILURE'))
    const { read } = scripted(failed, {
      'check-runs/1/annotations?per_page=100': ok(Array.from({ length: 30 }, () => annotation('failure', 'x'))),
    })
    const result = await read()
    if ('code' in result) throw new Error(result.message)
    expect(result.truncated).toBe(true)
    expect(result.failures).toHaveLength(6)
    expect(result.failures[0]?.annotations).toHaveLength(20)
    expect(result.failures[0]?.annotationsTruncated).toBe(true)
  })
})
