// @vitest-environment jsdom
/** A site request keeps the Host's text and answer labels. */

import { cleanup, render } from '@testing-library/react'
import { PAGE_DIALOG_QUESTION, SITE_ACCESS_QUESTION } from '@deepseek-ai/dsh-browser-cdp/types'
import type { ApprovalCardInput } from '@deepseek-ai/dsh-client-ui-approval/client'
import { keyedObservableHook } from '@deepseek-ai/dsh-client-ui-renderer/src/client/bindings.tsx'
import { createWaterfallRequest, PendingQuestion } from '@deepseek-ai/dsh-client-ui-user-questions/src/client/contract/slots.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { selectSiteApproval, SiteApproval, type SiteApprovalProps } from '../src/client/SiteApproval.tsx'

type Item = PendingQuestion['questions'][number]
type SessionId = ConstructorParameters<typeof PendingQuestion>[0]

const SITE: Item = {
  id: SITE_ACCESS_QUESTION, question: 'Allow?', detail: 'Scope',
  intent: {
    kind: 'approval', approve: 'yes', reject: 'no', remember: { approve: 'always', reject: 'never' },
    display: { question: { en: 'Allow?', zh: '允许吗？' }, detail: { en: 'Scope', zh: '范围' } },
  },
}

const pendingOf = (...items: Item[]) => new PendingQuestion('s1' as SessionId, items)

function show(pending: PendingQuestion): ApprovalCardInput {
  const card = vi.fn((_name: string, _input: ApprovalCardInput) => null)
  render(<SiteApproval {...{
    matched: selectSiteApproval(pending),
    useQuestionCard: keyedObservableHook(key => pending.key === key ? pending : undefined),
    renderFactorySlot: card, resolveText: (text: { en: string; zh?: string }) => text.zh ?? text.en,
  } as SiteApprovalProps} />)
  const [name, input] = card.mock.calls[0] ?? []
  expect(name).toBe('conversation.approval.card')
  if (input === undefined) throw new Error('no card was rendered')
  return input
}

afterEach(cleanup)

it('takes only the browser\'s own request', () => {
  expect(selectSiteApproval(pendingOf(SITE))).not.toBeNull()
  expect(selectSiteApproval(undefined)).toBeNull()
  for (const items of [[], [SITE, SITE], [{ ...SITE, id: 'cua-app-access' }], [{ id: SITE_ACCESS_QUESTION, question: 'Plain' }]]) {
    expect(selectSiteApproval(pendingOf(...items))).toBeNull()
  }
})

it.each([
  ['onAllow', 'yes'], ['onReject', 'no'], ['rememberAllow', 'always'], ['rememberReject', 'never'],
] as const)('%s answers "%s"', async (action, label) => {
  const pending = pendingOf(SITE)
  const request = createWaterfallRequest(undefined, undefined, () => {})
  pending.attachWaterfall(request.channel)
  const card = show(pending)
  expect(card).toMatchObject({ title: '允许吗？', description: '范围' })
  expect(card.canAnswer()).toBe(true)
  const { onAllow, onReject, remember } = card
  await { onAllow, onReject, rememberAllow: remember?.onAllow, rememberReject: remember?.onReject }[action]?.()
  await expect(request.result).resolves.toEqual({ answers: [{ id: SITE_ACCESS_QUESTION, selected: [label] }] })
  pending.close()
  expect(card.canAnswer()).toBe(false)
})

it('shows a dialog of a page, with its own word for yes', async () => {
  const pending = pendingOf({
    id: PAGE_DIALOG_QUESTION, question: 'Answer?', detail: 'Says',
    intent: { kind: 'approval', approve: 'OK', reject: 'Cancel', display: { question: { en: 'Answer?' }, approve: { en: 'OK', zh: '确定' } } },
  })
  const request = createWaterfallRequest(undefined, undefined, () => {})
  pending.attachWaterfall(request.channel)
  const card = show(pending)
  expect(card).toMatchObject({ title: 'Answer?', description: 'Says', allowLabel: '确定' })
  await card.onAllow()
  await expect(request.result).resolves.toEqual({ answers: [{ id: PAGE_DIALOG_QUESTION, selected: ['OK'] }] })
  // A prompt needs the form with a text field.
  expect(selectSiteApproval(pendingOf({ id: PAGE_DIALOG_QUESTION, question: 'Text?' }))).toBeNull()
})

it('offers no lasting answer when the Host cannot save one', () => {
  const card = show(pendingOf({ id: SITE_ACCESS_QUESTION, question: 'Allow?', intent: { kind: 'approval', approve: 'yes', reject: 'no' } }))
  expect(card).toMatchObject({ title: 'Allow?' })
  for (const absent of ['remember', 'description']) expect(card).not.toHaveProperty(absent)
})
