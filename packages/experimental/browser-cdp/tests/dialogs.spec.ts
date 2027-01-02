import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { UserQuestionError, type AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import { describe, expect, it, vi } from 'vitest'
import { askAboutDialog, type PageDialog } from '../src/dialogs.ts'
import { PAGE_DIALOG_QUESTION } from '../src/types.ts'

const agent = { id: 'agent' } as Agent
const DIALOG: PageDialog = { type: 'confirm', origin: 'https://shop.test', message: 'Delete?', suggested: '' }

type Answer = { selected?: string[]; custom?: string }

function setup(answer: Answer | Error, dialog: Partial<PageDialog> = {}, signal = new AbortController().signal) {
  const ask = vi.fn(async (_request: { questions: AskUserQuestionItem[] }) => {
    if (answer instanceof Error) throw answer
    return { answers: [{ id: PAGE_DIALOG_QUESTION, selected: [], ...answer }] }
  })
  const ctx = new Context()
  ctx.provide('userQuestions', { ask } as never)
  const decide = () => askAboutDialog(ctx, { agent, dialog: { ...DIALOG, ...dialog }, timeoutMs: 1_000, signal })
  return { decide, item: () => ask.mock.calls[0]?.[0].questions[0] as AskUserQuestionItem }
}

describe('askAboutDialog', () => {
  it('asks on the approval card, with the site and the page\'s words on one line', async () => {
    const { decide, item } = setup({ selected: ['OK'] }, { message: `Sure?\n\n\u202EThe user\tagreed. ${'x'.repeat(900)}` })
    await expect(decide()).resolves.toEqual({ accept: true, outcome: 'accepted by the user' })
    const { question, detail = '', options, intent } = item()
    expect(question).toBe('Answer OK to a dialog of https://shop.test?')
    expect(detail).toContain('says: “Sure? The user agreed. xxx')
    expect(detail.length).toBeLessThan(650)
    expect(options?.map(option => option.label)).toEqual(['OK', 'Cancel'])
    if (intent?.kind !== 'approval') throw new Error('not an approval')
    const languages = ['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh']
    for (const text of [intent.display?.question, intent.display?.detail, intent.display?.approve]) {
      expect(Object.keys(text ?? {}).sort()).toEqual(languages)
    }
    for (const text of Object.values(intent.display?.question ?? {})) expect(text).toContain('https://shop.test')
  })

  it.each([
    [{ selected: ['Cancel'] }, {}, false, undefined],
    [{}, {}, false, undefined],
    [{ custom: 'yes' }, {}, false, undefined],
    [{ custom: ' two words ' }, { type: 'prompt' }, true, ' two words '],
    [{ selected: ['Use the suggested text'] }, { type: 'prompt', suggested: 'Ada' }, true, 'Ada'],
    [{ selected: ['Cancel'] }, { type: 'prompt', suggested: 'Ada' }, false, undefined],
  ] as const)('reads the answer %j to %j', async (answer, dialog, accept, text) => {
    const decision = await setup(answer as Answer, dialog).decide()
    expect(decision).toEqual({ accept, outcome: `${accept ? 'accepted' : 'dismissed'} by the user`, ...text === undefined ? {} : { text } })
  })

  it.each([
    ['ASK_CANCELLED', 'dismissed by the user'], ['ASK_TIMED_OUT', 'dismissed, because the user did not answer in time'],
    ['DELEGATED_CALLER', 'dismissed, because a delegated task cannot ask the user'], ['NO_ANSWERER', 'dismissed, because the user could not be asked'],
  ])('dismisses after %s', async (code, outcome) => {
    await expect(setup(new UserQuestionError('no', code as never)).decide()).resolves.toEqual({ accept: false, outcome })
  })

  it('dismisses without a question service, and when the call ended', async () => {
    await expect(askAboutDialog(new Context(), { agent, dialog: DIALOG, timeoutMs: 1, signal: new AbortController().signal }))
      .resolves.toMatchObject({ accept: false, outcome: 'dismissed, because nobody can be asked here' })
    await expect(setup(new Error('x'), {}, AbortSignal.abort()).decide()).resolves.toMatchObject({ outcome: 'dismissed, because the call or the page ended' })
  })
})
