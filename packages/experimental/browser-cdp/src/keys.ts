/** Key names and combinations as Chromium input events. @module */

import { BrowserError } from './error.ts'

/** A key held during another input. */
export type KeyModifier = 'alt' | 'ctrl' | 'meta' | 'shift'

/** Fields of one `Input.dispatchKeyEvent` press. */
export interface KeyStroke {
  readonly key: string
  readonly code: string
  readonly windowsVirtualKeyCode: number
  readonly modifiers: number
  /** Text the key inserts; absent when it inserts none. */
  readonly text?: string
  /** Editing commands. macOS runs them in the application menu, which these events do not reach. */
  readonly commands: readonly string[]
}

const BITS: Readonly<Record<KeyModifier, number>> = { alt: 1, ctrl: 2, meta: 4, shift: 8 }

const MODIFIERS: Readonly<Record<string, KeyModifier>> = {
  alt: 'alt', option: 'alt', ctrl: 'ctrl', control: 'ctrl', meta: 'meta', cmd: 'meta', command: 'meta', super: 'meta', win: 'meta', shift: 'shift',
}

type NamedKey = readonly [key: string, virtualKey: number, text?: string]

const NAMED: Readonly<Record<string, NamedKey>> = {
  enter: ['Enter', 13, '\r'], return: ['Enter', 13, '\r'], tab: ['Tab', 9], escape: ['Escape', 27], esc: ['Escape', 27],
  backspace: ['Backspace', 8], delete: ['Delete', 46], space: [' ', 32, ' '], insert: ['Insert', 45],
  arrowup: ['ArrowUp', 38], up: ['ArrowUp', 38], arrowdown: ['ArrowDown', 40], down: ['ArrowDown', 40],
  arrowleft: ['ArrowLeft', 37], left: ['ArrowLeft', 37], arrowright: ['ArrowRight', 39], right: ['ArrowRight', 39],
  home: ['Home', 36], end: ['End', 35], pageup: ['PageUp', 33], pagedown: ['PageDown', 34],
  ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`f${index + 1}`, [`F${index + 1}`, 112 + index]] as const)),
}

const EDITING: Readonly<Record<string, string>> = { a: 'selectAll', z: 'undo', y: 'redo' }

/**
 * Editing commands of a key combination, which Chromium's macOS menu would otherwise run.
 * @param key - key name.
 * @param modifiers - Chromium's modifier number.
 * @returns command names, usually none.
 */
export function editingCommands(key: string, modifiers: number): string[] {
  const command = (modifiers & (BITS.ctrl | BITS.meta)) !== 0 ? EDITING[key.toLowerCase()] : undefined
  if (command === undefined) return []
  return [command === 'undo' && (modifiers & BITS.shift) !== 0 ? 'redo' : command]
}

/**
 * Combine held keys into Chromium's modifier number.
 * @param modifiers - held keys.
 * @returns the bit field.
 */
export function modifierBits(modifiers: readonly KeyModifier[]): number {
  return modifiers.reduce((bits, modifier) => bits | BITS[modifier], 0)
}

/**
 * Parse key names and combinations.
 * @param keys - combinations separated by spaces, with `+` inside one, such as `Control+a`.
 * @returns the presses in order.
 * @throws {BrowserError} `CDP_FAILED` for an unknown key.
 */
export function keyStrokes(keys: string): KeyStroke[] {
  const strokes = keys.trim().split(/\s+/u).filter(part => part !== '').map(parseStroke)
  if (strokes.length === 0) throw unknownKey(keys)
  return strokes
}

function parseStroke(combination: string): KeyStroke {
  // A trailing plus is the plus key itself.
  const parts = combination === '+' ? ['+'] : combination.replace(/\+\+$/u, '+Plus').split('+')
  const name = parts.at(-1) as string
  const held = parts.slice(0, -1).map((part) => {
    const modifier = MODIFIERS[part.toLowerCase()]
    if (modifier === undefined) throw unknownKey(combination)
    return modifier
  })
  const modifiers = modifierBits(held)
  const command = held.some(modifier => modifier === 'ctrl' || modifier === 'meta')
  const named = NAMED[name.toLowerCase()]
  if (named !== undefined) {
    const [key, windowsVirtualKeyCode, text] = named
    return { key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode, modifiers, ...text === undefined || command ? {} : { text }, commands: [] }
  }
  const character = name === 'Plus' ? '+' : name
  // One code point, which can be two UTF-16 units.
  if (character === '' || character.length !== String.fromCodePoint(character.codePointAt(0) as number).length) throw unknownKey(combination)
  const key = held.includes('shift') ? character.toUpperCase() : character
  const upper = character.toUpperCase()
  const letter = /^[A-Z]$/u.test(upper)
  const digit = /^\d$/u.test(character)
  const editing = command ? EDITING[character.toLowerCase()] : undefined
  const action = editing === 'undo' && held.includes('shift') ? 'redo' : editing
  let code = ''
  if (letter) code = `Key${upper}`
  else if (digit) code = `Digit${character}`
  return {
    key, code, windowsVirtualKeyCode: letter || digit ? upper.charCodeAt(0) : 0, modifiers, ...command ? {} : { text: key },
    commands: action === undefined ? [] : [action],
  }
}

function unknownKey(input: string): BrowserError {
  return new BrowserError(`"${input.slice(0, 80)}" is not a key. Use names such as Enter, Tab, ArrowDown, a, or Control+a.`, 'CDP_FAILED')
}
