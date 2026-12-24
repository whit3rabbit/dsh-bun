/** Minimal ZIP archives for documents that tests build in memory. */
import { crc32 } from 'node:zlib'

/**
 * Write stored entries as a ZIP archive.
 * @param parts - Part names and contents, in order; a name may repeat.
 * @param method - Compression method to declare.
 * @returns The archive.
 */
export function archive(parts: readonly (readonly [string, string | Uint8Array])[], method = 0): Uint8Array {
  const files: Buffer[] = [], directory: Buffer[] = []
  let offset = 0
  for (const [part, content] of parts) {
    const name = Buffer.from(part), data = Buffer.from(content)
    const local = Buffer.alloc(30), central = Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(method, 8)
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(method, 10)
    for (const [header, at] of [[local, 14], [central, 16]] as const) {
      header.writeUInt32LE(crc32(data), at); header.writeUInt32LE(data.byteLength, at + 4)
      header.writeUInt32LE(data.byteLength, at + 8); header.writeUInt16LE(name.byteLength, at + 12)
    }
    central.writeUInt32LE(offset, 42)
    files.push(local, name, data); directory.push(central, name)
    offset += 30 + name.byteLength + data.byteLength
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(parts.length, 8); end.writeUInt16LE(parts.length, 10)
  end.writeUInt32LE(directory.reduce((total, part) => total + part.byteLength, 0), 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...files, ...directory, end])
}
