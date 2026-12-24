import { describe, expect, it } from 'vitest'
import { differences, enabledRows, namesVendor } from './verify-enabled-plugins.ts'

describe('enabledRows', () => {
  it('finds rows inside groups and presets, and drops everything under a disabled one', () => {
    const rows = [
      { id: 'preset', name: 'preset', config: { plugins: [
        { id: 'group', name: 'cordis:group', config: [{ id: 'inner', name: 'a' }, { id: 'off', name: 'b', disabled: true }] },
      ] } },
      { id: 'closed', name: 'preset', disabled: true, config: { plugins: [{ id: 'hidden', name: 'c' }] } },
      // The value is only known at boot, so the row has to be reviewed.
      { id: 'conditional', name: 'd', disabled: { __jsExpr: 'process.platform === "win32"' } },
    ]
    expect(enabledRows(rows).map(row => row.id)).toEqual(['preset', 'group', 'inner', 'conditional'])
  })
})

describe('namesVendor', () => {
  it.each([
    ["const url = 'https://api.deepseek.com/v1'", true],
    ["  { provider: 'deepseek-official', model: 'x' },", true],
    ["fetch('https://api.example.cn/x')", true],
    [' * See https://api.deepseek.com for the format.', false],
    ["import x from '@deepseek-ai/dsh-llm'", false],
  ])('%s', (line, expected) => { expect(namesVendor(line)).toBe(expected) })
})

describe('differences', () => {
  const baseline = { rows: { 'web dsh-web': ['web'] }, vendorReferences: ['packages/a/src/index.ts'] }

  it('accepts the reviewed state', () => { expect(differences(baseline, structuredClone(baseline))).toEqual([]) })

  it('reports a new row, a known row in another profile, a new reference, and stale entries', () => {
    expect(differences(baseline, { rows: { 'web dsh-web': ['sdk', 'web'], 'aux dsh-aux': ['web'] }, vendorReferences: ['row aux'] })).toEqual([
      'new row web dsh-web (sdk)', 'new row aux dsh-aux (web)', 'new vendor reference row aux',
      'gone vendor reference packages/a/src/index.ts',
    ])
  })
})
