import { describe, expect, it } from 'vitest'
import { beyondBaseline, countByKey, parseCheckOutput } from './check-types.ts'

const preconnect = 'a.spec.ts(1,2): error TS2352: Conversion of type \'Mock\' to type \'typeof fetch\' may be a mistake.\n'
  + '  Property \'preconnect\' is missing in type \'Mock\' but required in type \'typeof fetch\'.\n'
const vendored = 'vendor/cordis/src/x.ts(1,1): error TS7053: Element implicitly has an \'any\' type.\n'
const own = 'b.ts(3,4): error TS2322: Type \'string\' is not assignable to type \'number\'.\n  Nested detail.\n'

describe('check-types output', () => {
  it('accepts a clean run', () => {
    expect(parseCheckOutput('', 0)).toEqual([])
  })

  it('drops vendored and fetch.preconnect diagnostics', () => {
    expect(parseCheckOutput(`${preconnect}${vendored}${own}Found 3 errors in 3 files, checked 9 files [1ms]\n`, 1))
      .toEqual([{ key: 'b.ts TS2322', text: own.trimEnd() }])
  })

  it('throws when the checker fails without diagnostics or the total does not match', () => {
    expect(() => parseCheckOutput('error: cannot read tsconfig.json\n', 1)).toThrow('exited with 1')
    expect(() => parseCheckOutput(`${own}Found 2 errors in 1 file\n`, 1)).toThrow('but 1 were parsed')
  })
})

describe('check-types baseline', () => {
  const diagnostics = [{ key: 'b.ts TS2322', text: 'first' }, { key: 'b.ts TS2322', text: 'second' }]

  it('accepts as many diagnostics as recorded and reports a file that gains one', () => {
    expect(beyondBaseline(diagnostics, countByKey(diagnostics))).toEqual([])
    expect(beyondBaseline(diagnostics, { 'b.ts TS2322': 1 })).toEqual(diagnostics)
    expect(beyondBaseline(diagnostics, {})).toEqual(diagnostics)
  })
})
