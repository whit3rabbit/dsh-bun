/** Opens GitHub pull requests through the REST API. */

import type { ChangeRequestRef, ForgeCreateRequest, ForgeCreateResult, ForgeFailure, ForgeRepository } from '@deepseek-ai/dsh-experimental-forge'
import { z } from 'zod'
import { AUTHENTICATION, parseJson, refusal } from './client.ts'
import { GhUnavailableError } from './gh.ts'
import type { GhOutput, GhRunner } from './gh.ts'
import { REFUSED } from './mutation.ts'

const created = z.object({ number: z.number().int().positive() })

/**
 * Open a pull request, or return the open one of its head branch. The branch is looked up first, and again when GitHub
 * refuses because another process opened one meanwhile. The creation itself is sent once.
 * @param gh - runs `gh` on the Host.
 * @param repository - repository of both branches, already checked for inlining.
 * @param request - branches, title, description, and draft flag, which travel as JSON on standard input.
 * @param find - finds the open pull requests of the head branch.
 * @param signal - cancellation of the requests.
 * @returns the pull request, or why there is none; `unknown` when GitHub may have created it.
 */
export async function createGitHubPullRequest(
  gh: GhRunner, repository: ForgeRepository, request: ForgeCreateRequest,
  find: () => Promise<readonly ChangeRequestRef[] | ForgeFailure>, signal: AbortSignal,
): Promise<ForgeCreateResult> {
  const { host, owner, name } = repository
  const open = await find()
  if ('code' in open) return { ok: false, code: open.code === 'unauthenticated' ? 'unauthenticated' : 'failed', message: open.message }
  if (open[0] !== undefined) return { ok: true, ref: open[0], existing: true }
  let output: GhOutput
  try {
    output = await gh(['api', '--hostname', host, '--method', 'POST', `repos/${owner}/${name}/pulls`, '--input', '-'], signal, JSON.stringify({
      title: request.title, body: request.body, head: request.head, base: request.base, draft: request.draft,
    }))
  } catch (error) {
    if (signal.aborted) throw signal.reason
    // A creation that outlived its deadline or its output limit may have been applied.
    return { ok: false, code: error instanceof GhUnavailableError ? 'failed' : 'unknown', message: error instanceof Error ? error.message : String(error) }
  }
  if (output.exitCode === 0) {
    const pull = created.safeParse(parseJson(output.stdout))
    return pull.success ? { ok: true, ref: { repository, number: pull.data.number }, existing: false }
      : { ok: false, code: 'unknown', message: 'unexpected GitHub response to the pull request creation' }
  }
  const { message, status } = refusal(output)
  if (status === '422') {
    const raced = await find()
    if (!('code' in raced) && raced[0] !== undefined) return { ok: true, ref: raced[0], existing: true }
    return { ok: false, code: 'failed', message: validation(output.stdout) ?? message }
  }
  if (AUTHENTICATION.test(output.stderr)) return { ok: false, code: 'unauthenticated', message }
  return { ok: false, code: REFUSED.test(output.stderr) ? 'failed' : 'unknown', message }
}

const refused = z.object({
  message: z.string(),
  errors: z.array(z.object({ message: z.string().optional(), field: z.string().optional(), code: z.string().optional() })),
})

/** GitHub's reasons for a refused field, whose top message only says "Validation Failed". */
function validation(stdout: string): string | undefined {
  const body = refused.safeParse(parseJson(stdout))
  if (!body.success) return undefined
  const reasons = body.data.errors.map(({ message, field, code }) => message ?? [field, code].filter(Boolean).join(' is ')).filter(reason => reason !== '')
  return reasons.length === 0 ? undefined : `${body.data.message}: ${reasons.join('; ')}`
}
