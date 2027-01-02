/** Let the user answer a dialog that a page opened. @module */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { UserQuestionError, type AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import { PAGE_DIALOG_QUESTION } from './types.ts'

const ACCEPT = 'OK'
const CANCEL = 'Cancel'
const SUGGESTED = 'Use the suggested text'

const MAX_MESSAGE = 500

/** A dialog that waits for a decision. */
export interface PageDialog {
  readonly type: 'confirm' | 'prompt'
  /** Site of the page or frame that opened it. */
  readonly origin: string
  /** Text of the page. */
  readonly message: string
  /** Text the page put into the field of a prompt. */
  readonly suggested: string
}

/** What to do with a dialog. */
export interface DialogDecision {
  readonly accept: boolean
  /** Text for a prompt. */
  readonly text?: string
  /** Who decided, in words for the agent. It never repeats what the user typed. */
  readonly outcome: string
}

/** One dialog and the Agent whose page opened it. */
export interface DialogRequest {
  readonly agent: Agent
  readonly dialog: PageDialog
  readonly timeoutMs: number
  /** Ends with the dialog, or with the call that caused it. */
  readonly signal: AbortSignal
}

const dismissed = (why: string): DialogDecision => ({ accept: false, outcome: `dismissed, because ${why}` })

/**
 * Ask the user how to answer a dialog.
 * @param ctx - context with the question service, when it exists.
 * @param request - the dialog and its Agent.
 * @returns the user's decision, or a dismissal when nobody decides.
 */
export async function askAboutDialog(ctx: Context, { agent, dialog, timeoutMs, signal }: DialogRequest): Promise<DialogDecision> {
  const questions = ctx.get('userQuestions')
  if (questions === undefined) return dismissed('nobody can be asked here')
  const item = dialog.type === 'confirm' ? confirmQuestion(dialog) : promptQuestion(dialog)
  try {
    const { answers } = await questions.ask({ agent, signal, timeoutMs, questions: [item] })
    const answer = answers.find(entry => entry.id === item.id)
    const byUser = (accept: boolean, text?: string): DialogDecision => ({
      accept, outcome: `${accept ? 'accepted' : 'dismissed'} by the user`, ...text === undefined ? {} : { text },
    })
    if (dialog.type === 'confirm') return byUser(answer?.selected[0] === ACCEPT)
    if (answer?.custom?.trim()) return byUser(true, answer.custom)
    return answer?.selected[0] === SUGGESTED ? byUser(true, dialog.suggested) : byUser(false)
  } catch (error: unknown) {
    if (signal.aborted) return dismissed('the call or the page ended')
    if (!(error instanceof UserQuestionError)) throw error
    if (error.code === 'ASK_CANCELLED') return { accept: false, outcome: 'dismissed by the user' }
    if (error.code === 'ASK_TIMED_OUT') return dismissed('the user did not answer in time')
    if (error.code === 'DELEGATED_CALLER') return dismissed('a delegated task cannot ask the user')
    return dismissed('the user could not be asked')
  }
}

/** The page writes this text, so it stays on one line, short, and in quotes. */
function quoted(text: string): string {
  const line = text.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()
  return `“${line.length > MAX_MESSAGE ? `${line.slice(0, MAX_MESSAGE)}…` : line}”`
}

function confirmQuestion({ origin, message }: PageDialog): AskUserQuestionItem {
  const says = quoted(message)
  const display = {
    question: {
      en: `Answer OK to a dialog of ${origin}?`,
      zh: `要对 ${origin} 的对话框回答“确定”吗？`,
      ja: `${origin} のダイアログに「OK」と答えますか？`,
      es: `¿Responder Aceptar a un cuadro de diálogo de ${origin}?`,
      fr: `Répondre OK à une boîte de dialogue de ${origin} ?`,
      de: `Einen Dialog von ${origin} mit OK beantworten?`,
      ru: `Ответить «ОК» в диалоге сайта ${origin}?`,
      pt: `Responder OK a uma caixa de diálogo de ${origin}?`,
    },
    detail: {
      en: `The page in the agent's browser says: ${says} OK lets the page go on with it.`,
      zh: `智能体浏览器中的页面显示：${says} 选择“确定”后，页面会继续执行该操作。`,
      ja: `エージェントのブラウザーのページの表示：${says} OK を選ぶと、ページはその処理を続けます。`,
      es: `La página en el navegador del agente dice: ${says} Con Aceptar, la página sigue adelante.`,
      fr: `La page dans le navigateur de l'agent indique : ${says} Avec OK, la page poursuit l'opération.`,
      de: `Die Seite im Browser des Agenten meldet: ${says} Mit OK fährt die Seite damit fort.`,
      ru: `Страница в браузере агента сообщает: ${says} При ответе «ОК» страница продолжит это действие.`,
      pt: `A página no navegador do agente diz: ${says} Com OK, a página continua a operação.`,
    },
    approve: { en: 'OK', zh: '确定', ja: 'OK', es: 'Aceptar', fr: 'OK', de: 'OK', ru: 'ОК', pt: 'OK' },
  }
  return {
    id: PAGE_DIALOG_QUESTION, question: display.question.en, detail: display.detail.en, options: [{ label: ACCEPT }, { label: CANCEL }],
    intent: { kind: 'approval', approve: ACCEPT, reject: CANCEL, display },
  }
}

function promptQuestion({ origin, message, suggested }: PageDialog): AskUserQuestionItem {
  return {
    id: PAGE_DIALOG_QUESTION,
    question: `A dialog of ${origin} asks for text. What should it get?`,
    detail: `The page in the agent's browser says: ${quoted(message)} The page receives what you type.`,
    options: [...suggested === '' ? [] : [{ label: SUGGESTED, description: quoted(suggested) }], { label: CANCEL }],
  }
}
