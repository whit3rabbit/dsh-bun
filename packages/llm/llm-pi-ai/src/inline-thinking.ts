/**
 * Separation of thinking that a Chat Completions endpoint writes into the answer.
 *
 * MiniMax, Groq's `raw` format, and servers such as vLLM without a reasoning
 * parser return `<think>…</think>` at the start of `content`. pi-ai reads only
 * separate reasoning fields, so it reports that thinking as answer text.
 *
 * Only a tag that starts the response counts. A tag anywhere else, or one after
 * reasoning the endpoint separated itself, is text the model wrote about tags.
 *
 * @module dsh-llm-pi-ai/inline-thinking
 */

import type { AssistantMessage, AssistantMessageEvent, TextContent, ThinkingContent } from '@earendil-works/pi-ai'

const OPEN = '<think>'
const CLOSE = '</think>'

/** The literal text around inline thinking, which replay needs to send back what the model wrote. */
export type InlineThinkingTags = readonly [before: string, after: string]

/** A thinking block cut from answer text. */
export interface InlineThinkingContent extends ThinkingContent {
  inlineTags: InlineThinkingTags
}

/** Cut a text block that starts with {@link OPEN}; an unclosed tag makes all of it thinking. */
function cut(block: TextContent): { thinking: InlineThinkingContent; answer: TextContent } {
  const start = block.text.indexOf(OPEN) + OPEN.length
  const close = block.text.indexOf(CLOSE, start)
  const end = close === -1 ? block.text.length : close
  const rest = close === -1 ? '' : block.text.slice(end + CLOSE.length)
  const answer = rest.trimStart()
  return {
    thinking: {
      type: 'thinking',
      thinking: block.text.slice(start, end),
      inlineTags: [block.text.slice(0, start), close === -1 ? '' : CLOSE + rest.slice(0, rest.length - answer.length)],
    },
    answer: { ...block, text: answer },
  }
}

/** Length of the longest end of `text` that could be the start of {@link CLOSE}. */
function partialClose(text: string): number {
  for (let length = Math.min(CLOSE.length - 1, text.length); length > 0; length--) {
    if (text.endsWith(CLOSE.slice(0, length))) return length
  }
  return 0
}

/** Rewrites the events of one response; see {@link splitInlineThinking}. */
class InlineThinkingSplitter {
  /** `undecided` holds text back until it can no longer become the opening tag; `gap` skips the blank lines after the closing one. */
  private state: 'undecided' | 'plain' | 'thinking' | 'gap' | 'answer' = 'undecided'
  private held = ''
  private thinking = ''
  /** The answer becomes a block once it has text, or once a later block starts, so that block order matches the message. */
  private answerOpen = false

  private split(message: AssistantMessage): AssistantMessage {
    const [first, ...later] = message.content
    if (first?.type !== 'text') return message
    const { thinking, answer } = cut(first)
    return { ...message, content: [thinking, ...this.answerOpen ? [answer] : [], ...later] }
  }

  * push(event: AssistantMessageEvent): Generator<AssistantMessageEvent> {
    if (this.state === 'plain' || event.type === 'start') {
      yield event
    } else if (event.type === 'error') {
      // A failed response can end inside its text block.
      yield* this.release(event.error)
      yield event
    } else if (event.type === 'done') {
      yield { ...event, message: this.split(event.message) }
    } else if (event.contentIndex > 0) {
      yield* this.laterBlock(event)
    } else if (event.type === 'text_delta') {
      yield* this.textDelta(event.delta, event.partial)
    } else if (event.type === 'text_end') {
      yield* this.textEnd(event)
    } else if (event.type !== 'text_start') {
      // The first block is a tool call, or reasoning that the endpoint separated itself.
      this.state = 'plain'
      yield event
    }
  }

  private * laterBlock(event: Exclude<AssistantMessageEvent, { type: 'start' | 'done' | 'error' }>): Generator<AssistantMessageEvent> {
    if (this.state === 'undecided') {
      yield* this.release(event.partial)
      yield event
      return
    }
    yield* this.openAnswer(event.partial)
    yield { ...event, contentIndex: event.contentIndex + 1 }
  }

  private * textDelta(delta: string, partial: AssistantMessage): Generator<AssistantMessageEvent> {
    let text = this.held + delta
    this.held = ''
    if (this.state === 'undecided') {
      const seen = text.trimStart()
      if (!seen.startsWith(OPEN)) {
        this.held = text
        if (!OPEN.startsWith(seen)) yield* this.release(partial)
        return
      }
      this.state = 'thinking'
      yield { type: 'thinking_start', contentIndex: 0, partial }
      text = seen.slice(OPEN.length)
    }
    if (this.state === 'thinking') {
      const close = text.indexOf(CLOSE)
      const end = close === -1 ? text.length - partialClose(text) : close
      yield* this.think(text.slice(0, end), partial)
      if (close === -1) {
        this.held = text.slice(end)
        return
      }
      this.state = 'gap'
      yield { type: 'thinking_end', contentIndex: 0, content: this.thinking, partial }
      text = text.slice(close + CLOSE.length)
    }
    if (this.state === 'gap') {
      text = text.trimStart()
      if (text === '') return
      this.state = 'answer'
    }
    yield* this.openAnswer(partial)
    yield { type: 'text_delta', contentIndex: 1, delta: text, partial }
  }

  private * textEnd(event: Extract<AssistantMessageEvent, { type: 'text_end' }>): Generator<AssistantMessageEvent> {
    const { partial } = event
    const { state } = this
    yield* this.release(partial)
    if (state === 'undecided') {
      yield event
      return
    }
    if (state === 'thinking') yield { type: 'thinking_end', contentIndex: 0, content: this.thinking, partial }
    if (this.answerOpen) yield { type: 'text_end', contentIndex: 1, content: cut({ type: 'text', text: event.content }).answer.text, partial }
  }

  /** Release held text once nothing can follow it. */
  private * release(partial: AssistantMessage): Generator<AssistantMessageEvent> {
    const text = this.held
    this.held = ''
    if (this.state === 'undecided') {
      this.state = 'plain'
      if (text === '') return
      yield { type: 'text_start', contentIndex: 0, partial }
      yield { type: 'text_delta', contentIndex: 0, delta: text, partial }
    } else {
      yield* this.think(text, partial)
    }
  }

  private * think(delta: string, partial: AssistantMessage): Generator<AssistantMessageEvent> {
    if (delta === '') return
    this.thinking += delta
    yield { type: 'thinking_delta', contentIndex: 0, delta, partial }
  }

  private * openAnswer(partial: AssistantMessage): Generator<AssistantMessageEvent> {
    if (this.answerOpen) return
    this.answerOpen = true
    yield { type: 'text_start', contentIndex: 1, partial }
  }
}

/**
 * Report leading `<think>` text of a response as a thinking block before the
 * answer, in the events and in the completed message.
 * @param events - one Chat Completions turn's pi-ai event stream.
 * @returns the same stream, unchanged unless its first block is text that starts with `<think>`.
 */
export async function* splitInlineThinking(events: AsyncIterable<AssistantMessageEvent>): AsyncGenerator<AssistantMessageEvent> {
  const splitter = new InlineThinkingSplitter()
  for await (const event of events) yield* splitter.push(event)
}
