/** Browser events of the panel as input for the shown page. */

import type { BrowserTabView, BrowserViewerMessage } from '../types.ts'

type Mouse = Extract<BrowserViewerMessage, { type: 'mouse' }>
type Key = Extract<BrowserViewerMessage, { type: 'key' }>

/** Held keys of an event. */
export type HeldKeys = Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>

const BUTTONS = ['left', 'middle', 'right'] as const

const LINE_PIXELS = 16

function modifiers({ altKey, ctrlKey, metaKey, shiftKey }: HeldKeys): number {
  return (altKey ? 1 : 0) | (ctrlKey ? 2 : 0) | (metaKey ? 4 : 0) | (shiftKey ? 8 : 0)
}

/**
 * Translate a mouse event over the picture.
 * @param kind - what happened.
 * @param event - DOM event.
 * @param picture - where the picture is drawn, which can be smaller than the page.
 * @param page - size of the page area.
 * @returns the message, or undefined for a button pages do not know.
 */
export function mouseMessage(
  kind: Mouse['event'], event: MouseEvent, picture: DOMRect, page: Pick<BrowserTabView, 'width' | 'height'>,
): Mouse | undefined {
  if (picture.width <= 0 || picture.height <= 0) return undefined
  const pressed = kind === 'down' || kind === 'up'
  const button = pressed ? BUTTONS[event.button] : 'none'
  if (button === undefined) return undefined
  const wheel = kind === 'wheel' ? wheelPixels(event as WheelEvent, page.height) : { deltaX: 0, deltaY: 0 }
  return {
    type: 'mouse', event: kind, button, buttons: event.buttons, clicks: pressed ? event.detail : 0, modifiers: modifiers(event), ...wheel,
    x: (event.clientX - picture.left) * page.width / picture.width,
    y: (event.clientY - picture.top) * page.height / picture.height,
  }
}

function wheelPixels({ deltaMode, deltaX, deltaY }: WheelEvent, pageHeight: number): { deltaX: number; deltaY: number } {
  const unit = [1, LINE_PIXELS, pageHeight][deltaMode] ?? 1
  return { deltaX: deltaX * unit, deltaY: deltaY * unit }
}

/**
 * Translate a key event. Text that an input method composes or the clipboard inserts arrives as text instead.
 * @param kind - press or release.
 * @param event - DOM event.
 * @returns the message, or undefined for a key the page gets as text.
 */
export function keyMessage(kind: Key['event'], event: KeyboardEvent): Key | undefined {
  const { key, code, ctrlKey, metaKey } = event
  // Chromium's input events take this number, and some input methods report composition only as 229.
  // oxlint-disable-next-line typescript/no-deprecated -- no other property carries it
  const { keyCode } = event
  if (event.isComposing || keyCode === 229 || key === 'Dead' || key === 'Unidentified') return undefined
  const command = (ctrlKey || metaKey) && !event.getModifierState('AltGraph')
  if (command && key.toLowerCase() === 'v') return undefined
  const printed = /^.$/su.test(key) ? key : ''
  const text = key === 'Enter' ? '\r' : printed
  // Keys that only select a character, such as Option or AltGr, are part of its text.
  const held = command || printed === '' ? event : { altKey: false, ctrlKey: false, metaKey: false, shiftKey: event.shiftKey }
  return { type: 'key', event: kind, key, code, keyCode, modifiers: modifiers(held), text: command || kind === 'up' ? '' : text }
}

/**
 * Complete an address as people type it.
 * @param input - text of the address field.
 * @returns the address with its scheme: `http` for this computer, `https` for others.
 */
export function completeAddress(input: string): string {
  const text = input.trim()
  if (/^[a-z][a-z\d+.-]*:\/\//iu.test(text)) return text
  return /^(?:(?:[\w-]+\.)*localhost|127(?:\.\d+){3}|\[::1\])(?:[:/?#]|$)/iu.test(text) ? `http://${text}` : `https://${text}`
}
