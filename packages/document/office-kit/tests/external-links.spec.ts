/** Documents reach the interactive engine without any address outside their own archive. */
import { readFileSync } from 'node:fs'
import { unzipSync, strFromU8, zipSync, strToU8 } from 'fflate'
import { expect, it } from 'vitest'
import { withoutExternalLinks } from '../src/external-links.ts'
import { archive } from './archive.ts'

const RELS = 'ppt/slides/_rels/slide1.xml.rels', REMOTE = 'http://203.0.113.1/video.mp4'
const relationships = (rows: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Relationships xmlns="x">${rows}</Relationships>`
const rewritten = (rows: string) => strFromU8(unzipSync(withoutExternalLinks(archive([[RELS, relationships(rows)]])))[RELS]!)

it.each([
  ['a linked video', `<Relationship Id="r1" Type="t/video" Target="${REMOTE}" TargetMode="External"/>`],
  ['a video that claims to be a hyperlink', `<Relationship Id="r1" Type="t/hyperlink" Target="${REMOTE}" TargetMode="External"/>`],
  ['single quotes and another order', `<Relationship TargetMode='External' Target='${REMOTE}' Type='t' Id='r1' />`],
  ['a namespace prefix', `<p:Relationship Id="r1" Type="t" Target="${REMOTE}" TargetMode="External"></p:Relationship>`],
  ['a markup character in another attribute', `<Relationship Id="r1" Note="a>b" Type="t" Target="${REMOTE}" TargetMode="External"/>`],
  ['an escaped mode', `<Relationship Id="r1" Type="t" Target="${REMOTE}" TargetMode="Ext&#101;rnal"/>`],
  ['an address without a mode', `<Relationship Id="r1" Type="t" Target="${REMOTE}"/>`],
  ['an escaped address without a mode', '<Relationship Id="r1" Type="t" Target="http&#58;//203.0.113.1/v"/>'],
  ['a network share', '<Relationship Id="r1" Type="t" Target="\\\\203.0.113.1\\share\\v.mp4"/>'],
  ['a host without a scheme', '<Relationship Id="r1" Type="t" Target="//203.0.113.1/v.mp4"/>'],
  ['a local file', '<Relationship Id="r1" Type="t" Target="file:///etc/hosts" TargetMode="External"/>'],
])('replaces %s', (_name, row) => {
  const text = rewritten(row)
  expect(text).toContain('Id="r1"')
  expect(text).toContain('Target="about:blank" TargetMode="External"')
  expect(text).not.toMatch(/203\.0\.113|etc\/hosts/)
})

it('keeps the parts of the package and the relationships between them', () => {
  const row = '<Relationship Id="r1" Type="t/image" Target="../media/image 1.png"/><Relationship Id="r2" Type="t" Target="/ppt/x.xml" TargetMode="Internal"/>'
  const parts = { '[Content_Types].xml': strToU8('<Types/>'), 'ppt/media/größe.png': Uint8Array.of(1, 2, 3), [RELS]: strToU8(relationships(row)) }
  const result = unzipSync(withoutExternalLinks(zipSync(parts)))
  expect(Object.keys(result)).toEqual(Object.keys(parts))
  expect(result['ppt/media/größe.png']).toEqual(parts['ppt/media/größe.png'])
  expect(strFromU8(result[RELS]!)).toContain('<Relationship Id="r1" Type="t/image" Target="../media/image 1.png"/><Relationship Id="r2" Type="t" Target="/ppt/x.xml"/>')
})

it('finds relationship parts whatever the case of their name, and drops bytes outside the listed parts', () => {
  const rows = `<Relationship Id="r1" Type="t" Target="${REMOTE}" TargetMode="External"/>`
  const upper = withoutExternalLinks(archive([['ppt/_RELS/A.RELS', relationships(rows)]]))
  expect(strFromU8(unzipSync(upper)['ppt/_RELS/A.RELS']!)).toContain('about:blank')
  // A second archive in front of the listed one could be what another reader finds first.
  const hidden = archive([[RELS, relationships(rows)]]), listed = archive([])
  const both = Buffer.concat([hidden.subarray(0, hidden.byteLength - 22), listed])
  expect(Buffer.from(withoutExternalLinks(both)).includes('203.0.113.1')).toBe(false)
})

it.each([
  ['no archive', () => Uint8Array.of(1, 2, 3)],
  ['a truncated archive', () => archive([[RELS, relationships('')]]).subarray(20)],
  ['a repeated part', () => archive([[RELS, relationships('')], [RELS.toUpperCase(), relationships('')]])],
  ['another compression method', () => archive([[RELS, relationships('')]], 12)],
  ['content that does not decompress', () => archive([[RELS, relationships('')]], 8)],
  ['a document type', () => archive([[RELS, `<!DOCTYPE a [<!ENTITY u "${REMOTE}">]>${relationships('')}`]])],
  ['a comment', () => archive([[RELS, relationships('<!-- -->')]])],
  ['a repeated attribute', () => archive([[RELS, relationships('<Relationship Id="a" Id="b"/>')]])],
  ['an unknown element', () => archive([[RELS, relationships('<Other/>')]])],
  ['an unfinished element', () => archive([[RELS, '<Relationships><Relationship Id="a"']])],
  ['a missing end', () => archive([[RELS, '<Relationships>']])],
  ['UTF-16 text', () => archive([[RELS, Buffer.from(`\ufeff${relationships('')}`, 'utf16le')]])],
  ['relationships beyond the limit', () => zipSync({ [RELS]: new Uint8Array(17 * 1024 * 1024).fill(32) })],
  ['a stored part beyond the limit', () => archive([[RELS, new Uint8Array(17 * 1024 * 1024).fill(32)]])],
])('refuses %s', (_name, bytes) => {
  expect(() => withoutExternalLinks(bytes())).toThrow(expect.objectContaining({ name: 'OfficeKitError', code: 'invalid-document' }))
})

it.each(['docx', 'xlsx', 'pptx'])('keeps every part of a real %s', (format) => {
  const source = readFileSync(new URL(`../../../../scripts/fixtures/office-render/color-blocks.${format}`, import.meta.url))
  const before = unzipSync(source), after = unzipSync(withoutExternalLinks(source))
  expect(Object.keys(after)).toEqual(Object.keys(before))
  for (const [name, content] of Object.entries(before)) if (!name.endsWith('.rels')) expect(after[name]).toEqual(content)
})
