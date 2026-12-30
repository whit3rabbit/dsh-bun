import { describe, expect, it } from 'vitest'
import { checkLogExcerpt } from '../src/index.ts'

describe('checkLogExcerpt', () => {
  it('drops timestamps, colors, and redrawn progress', () => {
    const log = [
      '\uFEFF2026-10-09T01:00:00.1234567Z \u001B[36;1mbun test\u001B[0m',
      '2026-10-09T01:00:01.0000000Z 10%\r50%\r100%\r',
      '2026-10-09T01:00:02.123456Z 00O $ make',
      '2026-10-09T01:00:03.123456Z 01E+failed',
      '', '',
    ].join('\n')
    expect(checkLogExcerpt(log)).toEqual({ text: 'bun test\n100%\n$ make\nfailed', truncated: false })
  })

  it('ends at the last line GitHub Actions marks as an error', () => {
    expect(checkLogExcerpt('one\n##[error]first\ntwo\n##[error]Process completed with exit code 1.\nPost job cleanup.\n'))
      .toEqual({ text: 'one\n##[error]first\ntwo\n##[error]Process completed with exit code 1.', truncated: true })
  })

  it('keeps the last lines of a long log', () => {
    const { text, truncated } = checkLogExcerpt(Array.from({ length: 500 }, (_, index) => `line ${index}`).join('\n'))
    expect(text.split('\n')).toHaveLength(150)
    expect(text.endsWith('line 499')).toBe(true)
    expect(truncated).toBe(true)
  })

  it('cuts a long line and bounds the whole excerpt', () => {
    expect(checkLogExcerpt(`${'x'.repeat(5_000)}\nend`)).toEqual({ text: `${'x'.repeat(1_000)}\nend`, truncated: true })
    const { text, truncated } = checkLogExcerpt(Array.from({ length: 100 }, () => 'y'.repeat(900)).join('\n'))
    expect(text.length).toBeLessThanOrEqual(12_000)
    expect(truncated).toBe(true)
  })

  it('reads an empty log and a hostile line of 200 KB', () => {
    expect(checkLogExcerpt('')).toEqual({ text: '', truncated: false })
    const started = performance.now()
    checkLogExcerpt('\u001B[0;'.repeat(50_000))
    expect(performance.now() - started).toBeLessThan(1_000)
  })
})
