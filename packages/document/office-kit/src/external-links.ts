/** Remove external targets from Office Open XML archives before the interactive engine draws them. */
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'
import { OfficeKitError } from './errors.ts'

/** Replaces every external target; no program fetches it. */
const INERT_TARGET = 'about:blank'
/** Limit on the relationship XML of one document: well above real documents, and it bounds a decompression attack. */
const MAX_RELATIONSHIP_BYTES = 16 * 1024 * 1024
const LOCAL_HEADER = 0x04034b50, CENTRAL_HEADER = 0x02014b50, END_HEADER = 0x06054b50
/** General-purpose flag for UTF-8 names, the only flag that matters after sizes move into the headers. */
const UTF8_NAME = 0x800

interface Entry {
  readonly name: Buffer
  readonly flags: number
  readonly method: number
  readonly crc: number
  readonly size: number
  /** Stored or deflated content. */
  readonly data: Buffer
}

/**
 * Rebuild a document so that no relationship points outside it. The interactive engine starts the operating system's
 * media player for a linked video or sound as soon as it draws the slide, which requests the address from the network;
 * it does so whatever type the relationship claims, so every external target goes. The preview follows no link.
 *
 * Only what this function parsed reaches the result: other bytes of the archive are dropped, so the engine cannot read
 * a relationship that was not checked.
 * @param bytes - Complete docx, xlsx, or pptx archive.
 * @returns A new archive with the same parts, and an inert target in place of each external one.
 * @throws {OfficeKitError} `invalid-document` for an archive or relationship part outside the plain subset that
 * Office programs write. A caller can still convert such a document to PDF, which requests nothing.
 */
export function withoutExternalLinks(bytes: Uint8Array): Uint8Array {
  let remaining = MAX_RELATIONSHIP_BYTES
  return writeArchive(readArchive(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)).map((entry) => {
    if (!entry.name.toString('latin1').toLowerCase().endsWith('.rels')) return entry
    const source = content(entry, remaining)
    remaining -= source.byteLength
    const data = Buffer.from(inertRelationships(source))
    return { ...entry, method: 8, crc: crc32(data), size: data.byteLength, data: deflateRawSync(data) }
  }))
}

function refuse(message: string, cause?: unknown): never {
  throw new OfficeKitError('invalid-document', `Office document cannot be opened for interactive preview: ${message}`,
    cause === undefined ? undefined : { cause })
}

function content(entry: Entry, limit: number): Buffer {
  if (entry.method === 0) return entry.data.byteLength > limit ? refuse('its relationships are too large.') : entry.data
  // A limit of zero would mean no limit.
  try { return inflateRawSync(entry.data, { maxOutputLength: Math.max(1, limit) }) } catch (error) {
    return refuse('a relationship part cannot be decompressed.', error)
  }
}

function readArchive(file: Buffer): Entry[] {
  try { return readEntries(file) } catch (error) {
    if (error instanceof OfficeKitError) throw error
    return refuse('its archive is damaged.', error)
  }
}

function readEntries(file: Buffer): Entry[] {
  let end = file.byteLength - 22
  while (end >= 0 && !(file.readUInt32LE(end) === END_HEADER && end + 22 + file.readUInt16LE(end + 20) === file.byteLength)) end--
  if (end < 0) refuse('it is not an Office Open XML archive.')
  const count = file.readUInt16LE(end + 10)
  let offset = file.readUInt32LE(end + 16)
  if (count === 0xffff || offset === 0xffffffff || file.readUInt32LE(end + 4) !== 0 || file.readUInt16LE(end + 8) !== count)
    refuse('its archive format is not supported.')
  const names = new Set<string>()
  return Array.from({ length: count }, () => {
    if (file.readUInt32LE(offset) !== CENTRAL_HEADER) refuse('its archive is damaged.')
    const flags = file.readUInt16LE(offset + 8), method = file.readUInt16LE(offset + 10)
    const length = file.readUInt32LE(offset + 20), size = file.readUInt32LE(offset + 24)
    const nameLength = file.readUInt16LE(offset + 28), header = file.readUInt32LE(offset + 42)
    const name = file.subarray(offset + 46, offset + 46 + nameLength)
    // Bit 0 marks encryption. A Zip64 size is stored as 0xffffffff.
    if ((flags & 1) !== 0 || (method !== 0 && method !== 8) || length === 0xffffffff || size === 0xffffffff || header === 0xffffffff)
      refuse('its archive format is not supported.')
    const key = name.toString('latin1').toLowerCase()
    if (names.has(key)) refuse('its archive repeats a part.')
    names.add(key)
    if (file.readUInt32LE(header) !== LOCAL_HEADER) refuse('its archive is damaged.')
    const start = header + 30 + file.readUInt16LE(header + 26) + file.readUInt16LE(header + 28)
    if (start + length > file.byteLength) refuse('its archive is damaged.')
    const crc = file.readUInt32LE(offset + 16), data = file.subarray(start, start + length)
    const entry = { name, flags: flags & UTF8_NAME, method, crc, size, data }
    offset += 46 + nameLength + file.readUInt16LE(offset + 30) + file.readUInt16LE(offset + 32)
    return entry
  })
}

function writeArchive(entries: readonly Entry[]): Uint8Array {
  const parts: Buffer[] = [], directory: Buffer[] = []
  let offset = 0
  for (const { name, flags, method, crc, size, data } of entries) {
    // Version 2.0, flags, method, 1980-01-01 00:00, checksum, sizes, name length, and no extra field.
    const fields = Buffer.alloc(26)
    fields.writeUInt16LE(20, 0); fields.writeUInt16LE(flags, 2); fields.writeUInt16LE(method, 4); fields.writeUInt16LE(0x21, 8)
    fields.writeUInt32LE(crc, 10); fields.writeUInt32LE(data.byteLength, 14); fields.writeUInt32LE(size, 18)
    fields.writeUInt16LE(name.byteLength, 22)
    const local = Buffer.alloc(4), central = Buffer.alloc(6), position = Buffer.alloc(14)
    local.writeUInt32LE(LOCAL_HEADER); central.writeUInt32LE(CENTRAL_HEADER); central.writeUInt16LE(20, 4)
    position.writeUInt32LE(offset, 10)
    parts.push(local, fields, name, data)
    directory.push(central, fields, position, name)
    offset += 30 + name.byteLength + data.byteLength
  }
  const end = Buffer.alloc(22), length = directory.reduce((total, part) => total + part.byteLength, 0)
  end.writeUInt32LE(END_HEADER); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, ...directory, end])
}

const ATTRIBUTE = /\s+([^\s=<>"'/]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y
const DECLARATION = /^\s*(?:<\?xml\s[^>]*\?>\s*)?/
/** A path inside the package: no scheme, no host, no backslash, and no character reference that could hide one. */
const INTERNAL_TARGET = /^(?!\/\/)[^:\\&]*$/

/** Write the relationships of one part again from their parsed attributes. */
function inertRelationships(source: Buffer): string {
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(source) } catch (error) {
    return refuse('a relationship part is not UTF-8.', error)
  }
  let position = (DECLARATION.exec(text) as RegExpExecArray)[0].length, open = 0, result = ''
  const tag = /\s*<(\/?)(?:[\w.-]+:)?(Relationships?)(?=[\s/>])/y
  const close = /\s*(\/?)>\s*/y
  while (position < text.length) {
    tag.lastIndex = position
    const start = tag.exec(text)
    if (start === null) return refuse('a relationship part has unexpected content.')
    const attributes = new Map<string, string>()
    position = tag.lastIndex
    for (;;) {
      ATTRIBUTE.lastIndex = position
      const attribute = ATTRIBUTE.exec(text)
      if (attribute === null) break
      const name = attribute[1] as string
      if (attributes.has(name)) return refuse('a relationship repeats an attribute.')
      attributes.set(name, (attribute[2] ?? attribute[3]) as string)
      position = ATTRIBUTE.lastIndex
    }
    close.lastIndex = position
    const stop = close.exec(text)
    if (stop === null) return refuse('a relationship part has unexpected content.')
    position = close.lastIndex
    open += start[1] === '/' ? -1 : stop[1] === '/' ? 0 : 1
    if (start[1] === '' && start[2] === 'Relationship') result += relationship(attributes)
  }
  if (open !== 0) return refuse('a relationship part has unexpected content.')
  return `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${result}</Relationships>`
}

function relationship(attributes: ReadonlyMap<string, string>): string {
  const mode = attributes.get('TargetMode'), target = attributes.get('Target') ?? ''
  const internal = (mode === undefined || mode === 'Internal') && INTERNAL_TARGET.test(target)
  const written = { Id: attributes.get('Id') ?? '', Type: attributes.get('Type') ?? '',
    Target: internal ? target : INERT_TARGET, ...(internal ? {} : { TargetMode: 'External' }) }
  return `<Relationship${Object.entries(written).map(([name, value]) => ` ${name}="${value.replaceAll('"', '&quot;')}"`).join('')}/>`
}
