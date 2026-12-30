/** Reads the logs of a merge request's failed jobs through the REST API. */

import { checkLogExcerpt } from '@deepseek-ai/dsh-experimental-forge'
import type {
  ChangeRequestRef, ChangeRequestSnapshot, ForgeCheckFailure, ForgeCheckFailures,
} from '@deepseek-ai/dsh-experimental-forge'
import type { GitLabApi } from './api.ts'
import { pool } from './pool.ts'
import { checkedProject } from './urls.ts'

/** Most failed jobs one read covers. */
const MAX_FAILURES = 6

/** The job in the address of a check. */
const JOB = /\/-\/jobs\/(\d+)$/

/**
 * Read why the jobs of a merge request's head pipeline failed. GitLab has no annotations, so there is only the log.
 * @param api - GitLab reads.
 * @param snapshot - the merge request's status with all its checks.
 * @param ref - merge request the jobs belong to.
 * @param concurrency - most `glab` processes to run at once.
 * @param signal - cancellation of the read.
 * @returns the failed jobs.
 */
export async function readGitLabCheckFailures(
  api: GitLabApi, snapshot: ChangeRequestSnapshot, ref: ChangeRequestRef, concurrency: number, signal: AbortSignal,
): Promise<ForgeCheckFailures> {
  const project = encodeURIComponent(checkedProject(ref))
  const failed = snapshot.checks.filter(check => check.state === 'failure')
  const shown = failed.slice(0, MAX_FAILURES)
  const failures: ForgeCheckFailure[] = []
  await pool([...shown.entries()], concurrency, async ([index, check]) => {
    const job = JOB.exec(check.url ?? '')?.[1]
    const log = job === undefined ? undefined : await api.restText(ref.repository.host, `projects/${project}/jobs/${job}/trace`, signal)
    failures[index] = {
      check, annotations: [], annotationsTruncated: false,
      log: typeof log === 'string' ? checkLogExcerpt(log) : null,
      logFailure: typeof log === 'object' ? log : null,
    }
  })
  return { headSha: snapshot.headSha, failures, truncated: failed.length > shown.length }
}
