import { describe, expect, it } from 'vitest'
import { keyStrokes, modifierBits } from '../src/keys.ts'

describe('keyStrokes', () => {
  it('names special keys, letters, and digits', () => {
    expect(keyStrokes('Enter esc F5 a 7 é')).toMatchObject([
      { key: 'Enter', text: '\r' }, { key: 'Escape', windowsVirtualKeyCode: 27 }, { key: 'F5', windowsVirtualKeyCode: 116 },
      { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, text: 'a' }, { key: '7', code: 'Digit7', text: '7' }, { key: 'é', code: '', text: 'é' },
    ])
    expect(keyStrokes('Tab')[0]).not.toHaveProperty('text')
  })

  it('applies modifiers and keeps commands from inserting text', () => {
    expect(keyStrokes('Shift+a')).toMatchObject([{ key: 'A', text: 'A', modifiers: 8 }])
    expect(keyStrokes('Control+a')[0]).toMatchObject({ key: 'a', modifiers: 2, commands: ['selectAll'] })
    expect(keyStrokes('Control+a')[0]).not.toHaveProperty('text')
    expect(keyStrokes('cmd+shift+z')).toMatchObject([{ key: 'Z', modifiers: 12, commands: ['redo'] }])
    expect(modifierBits(['alt', 'ctrl', 'meta', 'shift'])).toBe(15)
  })

  it('accepts the plus key', () => {
    expect(keyStrokes('+')).toMatchObject([{ key: '+', text: '+' }])
    expect(keyStrokes('Control++')).toMatchObject([{ key: '+', modifiers: 2 }])
  })

  it.each(['', 'Hyper+a', 'NoSuchKey', 'Control+'])('rejects %j', (input) => {
    expect(() => keyStrokes(input)).toThrow(expect.objectContaining({ code: 'CDP_FAILED' }))
  })
})
