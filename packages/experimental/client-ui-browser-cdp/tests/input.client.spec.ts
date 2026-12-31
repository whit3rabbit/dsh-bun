// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { completeAddress, keyMessage, mouseMessage } from '../src/client/input.ts'

const PAGE = { width: 1_000, height: 800 }
const HALF = { left: 10, top: 20, width: 500, height: 400 } as DOMRect

it('maps a point on the shrunken picture to the page', () => {
  const event = new MouseEvent('mousedown', { clientX: 260, clientY: 220, button: 2, buttons: 2, detail: 2, shiftKey: true })
  expect(mouseMessage('down', event, HALF, PAGE)).toEqual({
    type: 'mouse', event: 'down', x: 500, y: 400, button: 'right', buttons: 2, clicks: 2, modifiers: 8, deltaX: 0, deltaY: 0,
  })
  expect(mouseMessage('move', event, HALF, PAGE)).toMatchObject({ button: 'none', clicks: 0 })
  expect(mouseMessage('down', new MouseEvent('mousedown', { button: 3 }), HALF, PAGE)).toBeUndefined()
  expect(mouseMessage('down', event, { left: 0, top: 0, width: 0, height: 0 } as DOMRect, PAGE)).toBeUndefined()
})

it.each([[0, 3], [1, 48], [2, 2_400]])('reads wheel unit %i', (deltaMode, deltaY) => {
  expect(mouseMessage('wheel', new WheelEvent('wheel', { deltaY: 3, deltaMode }), HALF, PAGE)).toMatchObject({ deltaY, button: 'none' })
})

it.each([
  [{ key: 'a', code: 'KeyA', keyCode: 65 }, { text: 'a', modifiers: 0 }],
  [{ key: 'A', code: 'KeyA', keyCode: 65, shiftKey: true }, { text: 'A', modifiers: 8 }],
  [{ key: 'å', code: 'KeyA', keyCode: 65, altKey: true }, { text: 'å', modifiers: 0 }],
  [{ key: 'Enter', code: 'Enter', keyCode: 13 }, { text: '\r', modifiers: 0 }],
  [{ key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, altKey: true }, { text: '', modifiers: 1 }],
  [{ key: 'a', code: 'KeyA', keyCode: 65, metaKey: true }, { text: '', modifiers: 4 }],
])('sends key %o', (init, expected) => {
  expect(keyMessage('down', new KeyboardEvent('keydown', init))).toMatchObject({ type: 'key', event: 'down', key: init.key, keyCode: init.keyCode, ...expected })
})

it('leaves pasting and composing to the text field', () => {
  for (const init of [{ key: 'v', metaKey: true }, { key: 'V', ctrlKey: true, shiftKey: true }, { key: 'a', isComposing: true }, { key: 'Process', keyCode: 229 }, { key: 'Dead' }]) {
    expect(keyMessage('down', new KeyboardEvent('keydown', init))).toBeUndefined()
  }
  expect(keyMessage('up', new KeyboardEvent('keyup', { key: 'a' }))).toMatchObject({ event: 'up', text: '' })
})

it.each([
  ['localhost:3000/a', 'http://localhost:3000/a'], ['127.0.0.1', 'http://127.0.0.1'], ['[::1]:80', 'http://[::1]:80'], ['app.localhost', 'http://app.localhost'],
  [' example.com ', 'https://example.com'], ['localhost.example.com', 'https://localhost.example.com'], ['http://example.com', 'http://example.com'], ['file:///etc', 'file:///etc'],
])('completes %s', (typed, address) => { expect(completeAddress(typed)).toBe(address) })
