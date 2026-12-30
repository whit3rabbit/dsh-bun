/** Reads the annotations and logs of a pull request's failed checks through the REST API. */

import { checkLogExcerpt } from '@deepseek-ai/dsh-experimental-forge'
import type {
  ChangeRequestCheck, ChangeRequestRef, ChangeRequestSnapshot, ForgeCheckAnnotation, ForgeCheckFailure, ForgeCheckFailures, ForgeFailure,
} from '@deepseek-ai/dsh-experimental-forge'
import { z } from 'zod'
import { parseJson } from './client.ts'
import type { GitHubClient } from './client.ts'
import { checkedRepository, isCommit } from './urls.ts'

/** Most failed checks one read covers, which bounds the `gh` processes it runs at once. */
const MAX_FAILURES = 6

/** Most annotations kept per check. */
const MAX_ANNOTATIONS = 20

/** GitHub's largest page. */
const PAGE = 100

/** The job in the address of a GitHub Actions check. The job's id is also the id of its check run. */
const ACTIONS_JOB = /\/actions\/runs\/\d+\/job\/(\d+)(?:[/?#]|$)/

const runsSchema = z.object({
  check_runs: z.array(z.object({ id: z.number().int().positive(), name: z.string(), details_url: z.string().nullable() })),
})

const annotationsSchema = z.array(z.object({
  path: z.string(), start_line: z.number().nullable(), annotation_level: z.string().nullable(), title: z.string().nullable(),
  message: z.string().nullable(),
}))

/**
 * Read why the checks of a pull request's head commit failed. GitHub keeps logs of GitHub Actions jobs only; other
 * check runs have annotations at most, and a commit status has neither.
 * @param client - host check and `gh` access of the provider.
 * @param snapshot - the pull request's status with all its checks.
 * @param ref - pull request the checks belong to.
 * @param signal - cancellation of the read.
 * @returns the failed checks, or why GitHub did not list its check runs.
 */
export async function readGitHubCheckFailures(
  client: GitHubClient, snapshot: ChangeRequestSnapshot, ref: ChangeRequestRef, signal: AbortSignal,
): Promise<ForgeCheckFailures | ForgeFailure> {
  const { host, owner, name } = checkedRepository(ref)
  const { headSha } = snapshot
  if (!isCommit(headSha)) return { code: 'unavailable', message: 'unexpected head commit in the GitHub response' }
  const repository = `repos/${owner}/${name}`
  const failed = snapshot.checks.filter(check => check.state === 'failure')
  const shown = failed.slice(0, MAX_FAILURES)
  const read = async (path: string): Promise<string | ForgeFailure> => await client.read(['api', '--hostname', host, path], signal)

  let others: ReadonlyMap<string, number> = new Map()
  if (shown.some(check => jobOf(check) === undefined)) {
    const output = await read(`${repository}/commits/${headSha}/check-runs?filter=latest&per_page=${PAGE}`)
    if (typeof output !== 'string') return output
    const runs = runsSchema.safeParse(parseJson(output))
    if (!runs.success) return { code: 'unavailable', message: 'unexpected GitHub response to the check run list' }
    others = new Map(runs.data.check_runs.map(run => [keyOf(run.name, run.details_url), run.id]))
  }

  const failures = await Promise.all(shown.map(async (check): Promise<ForgeCheckFailure> => {
    const job = jobOf(check)
    const run = job ?? others.get(keyOf(check.name, check.url))
    const [annotations, log] = await Promise.all([
      run === undefined ? undefined : read(`${repository}/check-runs/${run}/annotations?per_page=${PAGE}`),
      job === undefined ? undefined : read(`${repository}/actions/jobs/${job}/logs`),
    ])
    return {
      check,
      ...annotationsOf(annotations),
      log: typeof log === 'string' ? checkLogExcerpt(log) : null,
      logFailure: typeof log === 'object' ? log : null,
    }
  }))
  return { headSha, failures, truncated: failed.length > shown.length }
}

function jobOf(check: ChangeRequestCheck): number | undefined {
  const id = Number(ACTIONS_JOB.exec(check.url ?? '')?.[1])
  return Number.isSafeInteger(id) ? id : undefined
}

function keyOf(name: string, url: string | null): string {
  return JSON.stringify([name, url])
}

/** Failure annotations before warnings and notices. An answer GitHub refuses or changes counts as none: the log still tells. */
function annotationsOf(output: string | ForgeFailure | undefined): Pick<ForgeCheckFailure, 'annotations' | 'annotationsTruncated'> {
  const parsed = typeof output === 'string' ? annotationsSchema.safeParse(parseJson(output)) : undefined
  if (parsed?.success !== true) return { annotations: [], annotationsTruncated: false }
  const failures = parsed.data.filter(annotation => annotation.annotation_level === 'failure')
  const ordered = [...failures, ...parsed.data.filter(annotation => annotation.annotation_level !== 'failure')]
  return {
    annotations: ordered.slice(0, MAX_ANNOTATIONS).map(({ path, start_line: line, title, message }): ForgeCheckAnnotation => (
      { path, line, title: title === '' ? null : title, message: message ?? '' })),
    annotationsTruncated: ordered.length > MAX_ANNOTATIONS || parsed.data.length === PAGE,
  }
}
