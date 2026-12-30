/** Opens GitLab merge requests through the REST API. */

import type { ChangeRequestRef, ForgeCreateRequest, ForgeCreateResult, ForgeFailure, ForgeRepository } from '@deepseek-ai/dsh-experimental-forge'
import { z } from 'zod'
import type { GitLabApi } from './api.ts'
import { checkedProject } from './urls.ts'

const created = z.object({ iid: z.number().int().positive() })

/** How GitLab marks a draft: by its title. */
const DRAFT = 'Draft: '

/**
 * Open a merge request within one project, or return the open one of its source branch. The branch is looked up first,
 * and again when GitLab refuses with HTTP 409 because another process opened one meanwhile. The creation itself is sent
 * once.
 * @param api - GitLab writes.
 * @param repository - project of both branches.
 * @param request - branches, title, description, and draft flag, which travel as JSON on standard input.
 * @param find - finds the open merge requests of the source branch.
 * @param signal - cancellation of the requests.
 * @returns the merge request, or why there is none; `unknown` when GitLab may have created it.
 */
export async function createGitLabMergeRequest(
  api: GitLabApi, repository: ForgeRepository, request: ForgeCreateRequest,
  find: () => Promise<readonly ChangeRequestRef[] | ForgeFailure>, signal: AbortSignal,
): Promise<ForgeCreateResult> {
  // The number only satisfies the check of the project path.
  const project = encodeURIComponent(checkedProject({ repository, number: 1 }))
  const open = await find()
  if ('code' in open) return { ok: false, code: open.code === 'unauthenticated' ? 'unauthenticated' : 'failed', message: open.message }
  if (open[0] !== undefined) return { ok: true, ref: open[0], existing: true }
  const written = await api.write(repository.host,
    ['-X', 'POST', `projects/${project}/merge_requests`, '--input', '-', '-H', 'Content-Type: application/json'], signal, JSON.stringify({
      source_branch: request.head, target_branch: request.base,
      title: request.draft ? `${DRAFT}${request.title}` : request.title, description: request.body,
    }))
  if (written.ok) {
    const merge = created.safeParse(written.body)
    return merge.success ? { ok: true, ref: { repository, number: merge.data.iid }, existing: false }
      : { ok: false, code: 'unknown', message: 'unexpected GitLab response to the merge request creation' }
  }
  if (written.status === 409) {
    const raced = await find()
    if (!('code' in raced) && raced[0] !== undefined) return { ok: true, ref: raced[0], existing: true }
  }
  return { ok: false, ...written.failure }
}
