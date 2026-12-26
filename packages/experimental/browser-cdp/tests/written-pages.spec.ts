import { describe, expect, it } from 'vitest'
import { writtenPage } from '../src/written-pages.ts'

describe('writtenPage', () => {
  it.each([
    ['a written page', { path: '/w/index.HTML', diffs: [] }, '/w/index.HTML'],
    ['a written program', { path: '/w/index.ts' }, undefined],
    ['the last page of a patch', { diffs: [{ path: '/w/a.html', newText: 'a' }, { path: '/w/b.md', newText: 'b' }, { path: '/w/c.ts', newText: 'c' }] }, '/w/b.md'],
    ['a page a patch deleted', { diffs: [{ path: '/w/a.html', newText: '' }] }, undefined],
    ['malformed metadata', { diffs: [null, 3, { path: 4 }] }, undefined],
    ['no metadata', undefined, undefined],
  ])('%s', (_case, meta, page) => { expect(writtenPage(meta)).toBe(page) })
})
