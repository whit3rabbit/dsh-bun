/** Changes to a change request itself: the `forge:actions` service. */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { ForgeCore } from './core.ts'
import type {
  AutoMergeRequest, BranchUpdateRequest, ChangeRequestRef, ChangeRequestStateChange, ForgeActionFailure, ForgeCreateRequest,
  ForgeCreateResult, ForgeFailure, ForgeRepository, ForgeRerunRequest, ForgeReviewerCandidate, ForgeReviewersRequest, MergeRequest,
} from './types.ts'

/**
 * Changes to a change request itself: its state, merge, automatic merge, head branch, failed checks, and requested
 * reviewers. Provided as `forge:actions`; a plugin that lists `forge` and `forge:actions` in `inject` reads it as
 * `ctx.forge.actions`.
 */
export class ForgeActionService extends Service {
  /**
   * @param ctx - context of the forge plugin, which owns this service.
   * @param core - state and provider calls shared with the other forge services.
   */
  constructor(ctx: Context, private readonly core: ForgeCore) {
    super(ctx, 'forge:actions')
  }

  /**
   * Open a change request from one branch of a repository to another, or return the open one the head branch has.
   * @param repository - repository of both branches, served by a registered provider.
   * @param request - branches, title, description, and draft flag.
   * @param signal - cancellation of the request.
   * @returns the change request, or why there is none; `unknown` when the host may have created it. A request without a
   * title or with one branch as both head and base, and a provider that creates none, are `failed` without asking the host.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the repository's forge, or with
   * `signal.reason` when it aborts.
   */
  async create(repository: ForgeRepository, request: ForgeCreateRequest, signal: AbortSignal): Promise<ForgeCreateResult> {
    return await this.core.invoke(this.core.registration(repository.forge), signal, async ({ actions }, operation) => {
      const refuse = (message: string): ForgeCreateResult => ({ ok: false, code: 'failed', message })
      if (actions.create === undefined) return refuse('This provider creates no change requests')
      if (request.title.trim() === '') return refuse('A change request needs a title')
      if (request.head === '' || request.base === '') return refuse('A change request needs a head and a base branch')
      if (request.head === request.base) return refuse('The head and the base are the same branch')
      return await actions.create(repository, request, operation)
    })
  }

  /**
   * Mark a draft change request ready for review, then poll it at once when it is watched.
   * @param ref - change request served by a registered provider.
   * @param signal - cancellation of the request.
   * @returns undefined once the host accepted the change, or why it did not.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async markReady(ref: ChangeRequestRef, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const failure = await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.actions.markReady(ref, operation))
    this.core.refresh(ref)
    return failure
  }

  /**
   * Change the state of a change request, then poll it at once when it is watched.
   * @param ref - change request served by a registered provider.
   * @param change - the change of state to ask the host for.
   * @param signal - cancellation of the request.
   * @returns undefined once the host accepted the change, or why it did not; a provider that changes no state fails.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async changeState(ref: ChangeRequestRef, change: ChangeRequestStateChange, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    return await this.core.act(ref, signal, ({ actions }) => actions.changeState?.bind(actions), 'changes no state',
      (action, operation) => action(ref, change, operation))
  }

  /**
   * Merge a change request while its head is still `request.headSha`, then
   * poll it at once when it is watched.
   * @param ref - change request served by a registered provider.
   * @param request - merge method and the head commit the user confirmed.
   * @param signal - cancellation of the request.
   * @returns undefined once the host merged it, or why it did not.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async merge(ref: ChangeRequestRef, request: MergeRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const failure = await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.actions.merge(ref, request, operation))
    this.core.refresh(ref)
    return failure
  }

  /**
   * Turn the host's automatic merge of a change request on, while its head is still the request's `headSha`, or off,
   * then poll it at once when it is watched.
   * @param ref - change request served by a registered provider.
   * @param request - on with the merge method and the head commit the user confirmed, or off.
   * @param signal - cancellation of the request.
   * @returns undefined once the host accepted it, or why it did not; a provider that sets no automatic merge fails.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async setAutoMerge(
    ref: ChangeRequestRef, request: AutoMergeRequest, signal: AbortSignal,
  ): Promise<ForgeActionFailure | undefined> {
    return await this.core.act(ref, signal, ({ actions }) => actions.setAutoMerge?.bind(actions), 'sets no automatic merge',
      (action, operation) => action(ref, request, operation))
  }

  /**
   * Bring the base branch's new commits into a change request's head branch while its head is still
   * `request.headSha`, then poll it at once when it is watched.
   * @param ref - change request served by a registered provider.
   * @param request - update method and the head commit the user confirmed.
   * @param signal - cancellation of the request.
   * @returns undefined once the host accepted the update, or why it did not; a provider that updates no branches fails.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async updateBranch(ref: ChangeRequestRef, request: BranchUpdateRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    return await this.core.act(ref, signal, ({ actions }) => actions.updateBranch?.bind(actions), 'updates no branches',
      (action, operation) => action(ref, request, operation))
  }

  /**
   * Rerun the failed checks of a change request's head commit while the head is still `request.headSha`, then poll it
   * at once when it is watched.
   * @param ref - change request served by a registered provider.
   * @param request - the head commit whose checks the user saw.
   * @param signal - cancellation of the request.
   * @returns undefined once the host accepted the rerun, or why it did not; a provider that reruns no checks fails.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async rerunChecks(ref: ChangeRequestRef, request: ForgeRerunRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    return await this.core.act(ref, signal, ({ actions }) => actions.rerunChecks?.bind(actions), 'reruns no checks',
      (action, operation) => action(ref, request, operation))
  }

  /**
   * Request reviews of a change request from more reviewers, then poll it at once when it is watched.
   * @param ref - change request served by a registered provider.
   * @param request - the reviewers to ask.
   * @param signal - cancellation of the request.
   * @returns undefined once the host accepted the request, or why it did not; a provider that requests no reviews fails.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async requestReviews(
    ref: ChangeRequestRef, request: ForgeReviewersRequest, signal: AbortSignal,
  ): Promise<ForgeActionFailure | undefined> {
    return await this.core.act(ref, signal,
      ({ actions: { reviewers } }) => reviewers?.requestReviews.bind(reviewers), 'requests no reviews',
      (action, operation) => action(ref, request, operation))
  }

  /**
   * List accounts a review of a change request can be requested from.
   * @param ref - change request served by a registered provider.
   * @param query - text the login or name contains; empty for the host's suggestions and first accounts.
   * @param signal - cancellation of the read.
   * @returns the accounts, the host's suggestions first, or why the host did not list them; a provider that requests no
   * reviews returns `unsupported`.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async reviewerCandidates(
    ref: ChangeRequestRef, query: string, signal: AbortSignal,
  ): Promise<readonly ForgeReviewerCandidate[] | ForgeFailure> {
    return await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.actions.reviewers === undefined
        ? Promise.resolve({ code: 'unsupported', message: 'This provider requests no reviews' } as const)
        : provider.actions.reviewers.reviewerCandidates(ref, query, operation))
  }
}
