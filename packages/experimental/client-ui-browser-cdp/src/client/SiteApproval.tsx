/** Site approval over the existing pending-question answer channel. */

import type { SITE_ACCESS_QUESTION } from '@deepseek-ai/dsh-browser-cdp/types'
import type {} from '@deepseek-ai/dsh-client-ui-approval/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { QuestionComposerProps } from '@deepseek-ai/dsh-client-ui-user-questions/client'

// A client bundle cannot load another plugin's values; the type keeps the two ids equal.
const QUESTION_ID: typeof SITE_ACCESS_QUESTION = 'browser-site-access'

/**
 * Select the browser's site request; other interactions keep their renderer.
 * @param pending - the Session's currently elected interaction.
 * @returns the request, or null for another interaction.
 */
export function selectSiteApproval(pending: ComposerChainProps['pendingInteraction']) {
  if (pending?.kind !== 'question' || pending.questions.length !== 1) return null
  const [item] = pending.questions
  if (item?.id !== QUESTION_ID || item.intent?.kind !== 'approval') return null
  return { pending, item, intent: item.intent }
}

/** Composer bindings of one site request. */
export type SiteApprovalProps = PropsRuntime<'conversation.composer'> & PropsRenderFactories & Pick<QuestionComposerProps, 'useQuestionCard'> & {
  matched: NonNullable<ReturnType<typeof selectSiteApproval>>
  resolveText: (text: { en: string; [locale: string]: string }) => string
}

/**
 * Render a site request on the shared approval card. The Host wrote its text and owns the decision.
 * @param props - the pending question and renderer bindings.
 * @returns the card with the Host's answer labels.
 */
export function SiteApproval({ matched: { pending, item, intent }, useQuestionCard, resolveText, renderFactorySlot }: SiteApprovalProps) {
  const countdown = useQuestionCard(pending.key, snapshot => snapshot?.autoReject)
  const { display, remember, subject } = intent
  const detail = display?.detail === undefined ? item.detail : resolveText(display.detail)
  const answer = (label: string) => pending.answer({ answers: [{ id: item.id, selected: [label] }] })
  return renderFactorySlot('conversation.approval.card', {
    requestKey: pending.key,
    title: display === undefined ? item.question : resolveText(display.question),
    ...detail === undefined ? {} : { description: detail },
    ...subject === undefined ? {} : { subject },
    canAnswer: () => pending.snapshot().channel !== 'none' && !pending.snapshot().closed,
    onAllow: () => answer(intent.approve),
    onReject: () => answer(intent.reject),
    ...remember === undefined ? {} : {
      remember: { onAllow: () => answer(remember.approve), onReject: () => answer(remember.reject) },
    },
    ...countdown === undefined ? {} : { rejectCountdown: { remainingMs: countdown.remainingMs, onClear: countdown.hold } },
  })
}
