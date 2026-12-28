/**
 * Image handling for executables that run without Sharp beside them, built on `Bun.Image`.
 *
 * `Bun.Image` applies EXIF orientation but reports only size and format, and keeps color profiles in what it encodes.
 * This module therefore reads the other facts from file headers, and removes the metadata after encoding. It does not
 * convert colors, so images with a wide-gamut profile come out slightly less saturated than with Sharp.
 * @module
 */

import { AttachmentError } from '@deepseek-ai/dsh-attachment'
import { IMAGE_ENCODING_QUALITIES, type EncodedImage } from './encoding.ts'
import type { DecodedImageLimits, DetectedImage } from './image.ts'
import { requireSharp } from './sharp.ts'

interface BunImageInstance {
  resize(width: number, height: number, options?: { fit?: string; withoutEnlargement?: boolean }): BunImageInstance
  jpeg(options?: { quality?: number }): BunImageInstance
  webp(options?: { quality?: number }): BunImageInstance
  bytes(): Promise<Uint8Array>
}

/** Stands for an omitted side, because `resize` requires numbers. No JPEG or GIF can have a longer one. */
const UNBOUNDED_SIDE = 65_535

type BunImageCtor = new (data: Uint8Array) => BunImageInstance

function bunImageCtor(): BunImageCtor | undefined {
  const bunRuntime = (globalThis as { Bun?: { Image?: unknown } }).Bun
  return typeof bunRuntime?.Image === 'function' ? bunRuntime.Image as BunImageCtor : undefined
}

/**
 * Load Sharp, which is preferred wherever it is installed.
 * @returns Sharp, or `undefined` when it does not load and this module can stand in for it.
 * @throws Sharp's own load error when the runtime has no `Bun.Image` either.
 */
export function loadSharp(): ReturnType<typeof requireSharp> | undefined {
  try {
    return requireSharp()
  } catch (error) {
    if (bunImageCtor() === undefined) throw error
    return undefined
  }
}

function readU16BE(data: Uint8Array, offset: number): number {
  return ((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0)
}

function readU16LE(data: Uint8Array, offset: number): number {
  return (data[offset] ?? 0) | ((data[offset + 1] ?? 0) << 8)
}

function readU32BE(data: Uint8Array, offset: number): number {
  return (((data[offset] ?? 0) << 24)
    | ((data[offset + 1] ?? 0) << 16)
    | ((data[offset + 2] ?? 0) << 8)
    | (data[offset + 3] ?? 0)) >>> 0
}

function readU32LE(data: Uint8Array, offset: number): number {
  return ((data[offset] ?? 0)
    | ((data[offset + 1] ?? 0) << 8)
    | ((data[offset + 2] ?? 0) << 16)
    | ((data[offset + 3] ?? 0) << 24)) >>> 0
}

function ascii(data: Uint8Array, offset: number, length: number): string {
  let out = ''
  for (let i = 0; i < length; i++) out += String.fromCharCode(data[offset + i] ?? 0)
  return out
}

function parseExifOrientation(tiff: Uint8Array): number | undefined {
  if (tiff.length < 8) return undefined
  const le = tiff[0] === 0x49 && tiff[1] === 0x49
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d
  if (!le && !be) return undefined
  const u16 = (off: number) => le ? readU16LE(tiff, off) : readU16BE(tiff, off)
  const u32 = (off: number) => le ? readU32LE(tiff, off) : readU32BE(tiff, off)
  if (u16(2) !== 42) return undefined
  const ifdOffset = u32(4)
  if (ifdOffset + 2 > tiff.length) return undefined
  const entries = u16(ifdOffset)
  for (let i = 0; i < entries; i++) {
    const entry = ifdOffset + 2 + i * 12
    if (entry + 12 > tiff.length) break
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8)
      if (value >= 1 && value <= 8) return value
    }
  }
  return undefined
}

function inspectPng(data: Uint8Array): DetectedImage | undefined {
  if (data.length < 33) return undefined
  const width = readU32BE(data, 16)
  const height = readU32BE(data, 20)
  const bitDepth = data[24] ?? 8
  const colorType = data[25] ?? 2
  if (width === 0 || height === 0) return undefined
  let animated = false
  let carriesMetadata = false
  let hasTrns = false
  let offset = 8
  while (offset + 12 <= data.length) {
    const length = readU32BE(data, offset)
    const type = ascii(data, offset + 4, 4)
    if (offset + 12 + length > data.length) break
    if (type === 'acTL') animated = true
    else if (type === 'tRNS') hasTrns = true
    else if (type === 'iCCP' || type === 'eXIf' || type === 'tEXt' || type === 'zTXt' || type === 'iTXt' || type === 'cHRM' || type === 'pHYs') {
      if (type !== 'pHYs') carriesMetadata = true
    } else if (type === 'IEND') break
    offset += 12 + length
  }
  const hasAlpha = colorType === 4 || colorType === 6 || hasTrns
  const depth = bitDepth === 16 ? 'ushort' : 'uchar'
  const space = depth === 'ushort'
    ? 'rgb16'
    : (colorType === 0 || colorType === 4 ? 'b-w' : 'srgb')
  return { mediaType: 'image/png', width, height, animated, carriesMetadata, depth, space, hasAlpha }
}

function inspectJpeg(data: Uint8Array): DetectedImage | undefined {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return undefined
  let offset = 2
  let width = 0
  let height = 0
  let components = 3
  let orientation: number | undefined
  let carriesMetadata = false
  let foundSof = false
  while (offset + 1 < data.length) {
    if (data[offset] !== 0xff) break
    while (offset < data.length && data[offset] === 0xff) offset++
    if (offset >= data.length) break
    const marker = data[offset++] ?? 0
    if (marker === 0xd9 || marker === 0xda) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > data.length) break
    const length = readU16BE(data, offset)
    if (length < 2 || offset + length > data.length) break
    const payload = data.subarray(offset + 2, offset + length)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (payload.length >= 6) {
        height = readU16BE(payload, 1)
        width = readU16BE(payload, 3)
        components = payload[5] ?? 3
        foundSof = width > 0 && height > 0
      }
    } else if (marker === 0xe1) {
      carriesMetadata = true
      if (payload.length >= 6 && ascii(payload, 0, 6) === 'Exif\0\0') {
        orientation = parseExifOrientation(payload.subarray(6)) ?? orientation
      }
    } else if (marker === 0xe2 || marker === 0xed || marker === 0xfe) {
      carriesMetadata = true
    } else if (marker >= 0xe3 && marker <= 0xef && marker !== 0xee) {
      carriesMetadata = true
    }
    offset += length
  }
  if (!foundSof) return undefined
  const transposed = orientation !== undefined && orientation >= 5
  return {
    mediaType: 'image/jpeg',
    width: transposed ? height : width,
    height: transposed ? width : height,
    animated: false,
    carriesMetadata,
    depth: 'uchar',
    space: components === 4 ? 'cmyk' : components === 1 ? 'b-w' : 'srgb',
    hasAlpha: false,
  }
}

function inspectWebp(data: Uint8Array): DetectedImage | undefined {
  if (data.length < 21 || ascii(data, 0, 4) !== 'RIFF' || ascii(data, 8, 4) !== 'WEBP') return undefined
  let offset = 12
  let width = 0
  let height = 0
  let animated = false
  let carriesMetadata = false
  let hasAlpha = false
  while (offset + 8 <= data.length) {
    const fourcc = ascii(data, offset, 4)
    const size = readU32LE(data, offset + 4)
    const payloadStart = offset + 8
    if (payloadStart + size > data.length) break
    if (fourcc === 'VP8X' && size >= 10) {
      const flags = data[payloadStart] ?? 0
      if ((flags & 0x02) !== 0) animated = true
      if ((flags & 0x10) !== 0) hasAlpha = true
      if ((flags & 0x2c) !== 0) carriesMetadata = true // ICCP | EXIF | XMP
      width = 1 + ((data[payloadStart + 4] ?? 0) | ((data[payloadStart + 5] ?? 0) << 8) | ((data[payloadStart + 6] ?? 0) << 16))
      height = 1 + ((data[payloadStart + 7] ?? 0) | ((data[payloadStart + 8] ?? 0) << 8) | ((data[payloadStart + 9] ?? 0) << 16))
    } else if (fourcc === 'VP8 ' && size >= 10 && width === 0) {
      if (data[payloadStart + 3] === 0x9d && data[payloadStart + 4] === 0x01 && data[payloadStart + 5] === 0x2a) {
        width = readU16LE(data, payloadStart + 6) & 0x3fff
        height = readU16LE(data, payloadStart + 8) & 0x3fff
      }
    } else if (fourcc === 'VP8L' && size >= 5 && width === 0) {
      if (data[payloadStart] === 0x2f) {
        const bits = readU32LE(data, payloadStart + 1)
        width = (bits & 0x3fff) + 1
        height = ((bits >>> 14) & 0x3fff) + 1
        if (((bits >>> 28) & 1) === 1) hasAlpha = true
      }
    } else if (fourcc === 'ALPH') {
      hasAlpha = true
    } else if (fourcc === 'ANIM' || fourcc === 'ANMF') {
      animated = true
    } else if (fourcc === 'ICCP' || fourcc === 'EXIF' || fourcc === 'XMP ') {
      carriesMetadata = true
    }
    offset = payloadStart + size + (size & 1)
  }
  if (width === 0 || height === 0) return undefined
  return { mediaType: 'image/webp', width, height, animated, carriesMetadata, depth: 'uchar', space: 'srgb', hasAlpha }
}

function inspectGif(data: Uint8Array): DetectedImage | undefined {
  if (data.length < 14) return undefined
  const sig = ascii(data, 0, 6)
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return undefined
  const width = readU16LE(data, 6)
  const height = readU16LE(data, 8)
  if (width === 0 || height === 0) return undefined
  const packed = data[10] ?? 0
  let offset = 13
  if ((packed & 0x80) !== 0) {
    offset += 3 * (1 << ((packed & 0x07) + 1))
  }
  let frames = 0
  while (offset < data.length) {
    const introducer = data[offset++] ?? 0
    if (introducer === 0x3b) break
    if (introducer === 0x2c) {
      if (offset + 9 > data.length) break
      frames++
      const localPacked = data[offset + 8] ?? 0
      offset += 9
      if ((localPacked & 0x80) !== 0) offset += 3 * (1 << ((localPacked & 0x07) + 1))
      offset += 1 // LZW minimum code size
      while (offset < data.length) {
        const blockSize = data[offset++] ?? 0
        if (blockSize === 0) break
        offset += blockSize
      }
    } else if (introducer === 0x21) {
      offset += 1 // extension label
      while (offset < data.length) {
        const blockSize = data[offset++] ?? 0
        if (blockSize === 0) break
        offset += blockSize
      }
    } else {
      break
    }
    if (frames > 1) break
  }
  // Matches Sharp/libvips: gifload always decodes GIFs as RGBA.
  return { mediaType: 'image/gif', width, height, animated: frames > 1, carriesMetadata: false, depth: 'uchar', space: 'srgb', hasAlpha: true }
}

/**
 * Inspect PNG, JPEG, WebP, or GIF headers without decoding pixels.
 * @param data - complete encoded image bytes.
 * @returns detected metadata, or `undefined` if unsupported or malformed.
 */
export function inspectImageHeader(data: Uint8Array): DetectedImage | undefined {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    return inspectPng(data)
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return inspectJpeg(data)
  }
  if (data.length >= 12 && ascii(data, 0, 4) === 'RIFF' && ascii(data, 8, 4) === 'WEBP') {
    return inspectWebp(data)
  }
  if (data.length >= 6 && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) {
    return inspectGif(data)
  }
  return undefined
}

/**
 * Remove EXIF, XMP, ICC, IPTC and comment segments from a JPEG without re-encoding it.
 * @param data - complete JPEG bytes.
 * @returns the JPEG without metadata, or `data` itself when its segments cannot be parsed.
 */
export function stripJpegMetadata(data: Uint8Array): Uint8Array {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return data
  const parts: Uint8Array[] = [data.subarray(0, 2)]
  let offset = 2
  while (offset + 1 < data.length) {
    const markerStart = offset
    if (data[offset] !== 0xff) return data
    while (offset < data.length && data[offset] === 0xff) offset++
    if (offset >= data.length) return data
    const marker = data[offset++] ?? 0
    if (marker === 0xda || marker === 0xd9) {
      parts.push(data.subarray(markerStart))
      break
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(data.subarray(markerStart, offset))
      continue
    }
    if (offset + 2 > data.length) return data
    const length = readU16BE(data, offset)
    if (length < 2 || offset + length > data.length) return data
    const segmentEnd = offset + length
    const isMetadata = marker === 0xfe || (marker >= 0xe1 && marker <= 0xef && marker !== 0xee)
    if (!isMetadata) parts.push(data.subarray(markerStart, segmentEnd))
    offset = segmentEnd
  }
  let total = 0
  for (const part of parts) total += part.byteLength
  const out = new Uint8Array(total)
  let pos = 0
  for (const part of parts) {
    out.set(part, pos)
    pos += part.byteLength
  }
  return out
}

/**
 * Remove ICC, EXIF and XMP chunks from a WebP without re-encoding it.
 * @param data - complete WebP bytes.
 * @returns the WebP without metadata, or `data` itself when it has none or cannot be parsed.
 */
export function stripWebpMetadata(data: Uint8Array): Uint8Array {
  if (data.length < 12 || ascii(data, 0, 4) !== 'RIFF' || ascii(data, 8, 4) !== 'WEBP') return data
  const chunks: Uint8Array[] = []
  let offset = 12
  let stripped = false
  while (offset + 8 <= data.length) {
    const fourcc = ascii(data, offset, 4)
    const size = readU32LE(data, offset + 4)
    const end = offset + 8 + size + (size & 1)
    if (end > data.length) return data
    if (fourcc === 'ICCP' || fourcc === 'EXIF' || fourcc === 'XMP ') {
      stripped = true
    } else {
      const chunk = new Uint8Array(data.subarray(offset, end))
      if (fourcc === 'VP8X' && size >= 10) chunk[8] = (chunk[8] ?? 0) & ~0x2c
      chunks.push(chunk)
    }
    offset = end
  }
  if (!stripped) return data
  let payloadSize = 4 // 'WEBP'
  for (const chunk of chunks) payloadSize += chunk.byteLength
  const out = new Uint8Array(8 + payloadSize)
  out.set(data.subarray(0, 4), 0)
  out[4] = payloadSize & 0xff
  out[5] = (payloadSize >>> 8) & 0xff
  out[6] = (payloadSize >>> 16) & 0xff
  out[7] = (payloadSize >>> 24) & 0xff
  out.set(data.subarray(8, 12), 8)
  let pos = 12
  for (const chunk of chunks) {
    out.set(chunk, pos)
    pos += chunk.byteLength
  }
  return out
}

/**
 * Read image facts from the file header alone.
 * @param data - complete encoded image bytes.
 * @returns detected format, dimensions and pixel facts.
 * @throws `INVALID_IMAGE` for an unsupported or malformed header.
 */
export function bunProbeImage(data: Uint8Array): DetectedImage {
  const detected = inspectImageHeader(data)
  if (detected === undefined) {
    throw new AttachmentError('Unsupported or malformed image data.', 'INVALID_IMAGE')
  }
  return detected
}

/**
 * Check the dimension limits, then decode every pixel.
 * @param data - complete encoded image bytes.
 * @param limits - intrinsic-dimension admission limits, checked before any pixel is decoded.
 * @returns detected format, dimensions and pixel facts.
 * @throws an {@link AttachmentError} naming the exceeded limit, or `INVALID_IMAGE` for undecodable data.
 */
export async function bunDetectImage(data: Uint8Array, limits?: DecodedImageLimits): Promise<DetectedImage> {
  const ImageCtor = bunImageCtor()
  if (ImageCtor === undefined) {
    throw new AttachmentError('No image decoder available.', 'INVALID_IMAGE')
  }
  const detected = bunProbeImage(data)
  if (limits?.maxPixels !== undefined && detected.width * detected.height > limits.maxPixels) {
    throw new AttachmentError('Image exceeds the configured decoded-pixel limit.', 'IMAGE_TOO_MANY_PIXELS')
  }
  if (limits?.maxDimension !== undefined && Math.max(detected.width, detected.height) > limits.maxDimension) {
    throw new AttachmentError('Image exceeds the configured per-side pixel limit.', 'IMAGE_DIMENSION_TOO_LARGE')
  }
  try {
    // Encoding needs every pixel; the output is discarded.
    await new ImageCtor(data).jpeg().bytes()
  } catch (error) {
    throw new AttachmentError('Unsupported or malformed image data.', 'INVALID_IMAGE', { cause: error })
  }
  return detected
}

/**
 * Build the quality ladder that `encodingLadder` builds with Sharp: WebP keeps an alpha channel, everything else is JPEG.
 * @param data - complete encoded source bytes.
 * @param size - box the output fits in, without enlargement; an omitted side follows from the aspect ratio.
 * @param hasAlpha - decoded source alpha fact selecting the codec.
 * @returns encoders ordered from highest to lowest ladder quality, whose output carries no metadata.
 */
export function bunEncodingLadder(
  data: Uint8Array,
  size: { width?: number; height?: number },
  hasAlpha: boolean,
): Array<() => Promise<EncodedImage>> {
  const ImageCtor = bunImageCtor()
  if (ImageCtor === undefined) {
    throw new AttachmentError('No image encoder available.', 'ATTACHMENT_WRITE_FAILED')
  }
  const mediaType: EncodedImage['mediaType'] = hasAlpha ? 'image/webp' : 'image/jpeg'
  return IMAGE_ENCODING_QUALITIES.map(quality => async (): Promise<EncodedImage> => {
    const pipeline = new ImageCtor(data).resize(size.width ?? UNBOUNDED_SIDE, size.height ?? UNBOUNDED_SIDE, { fit: 'inside', withoutEnlargement: true })
    const raw = await (mediaType === 'image/webp'
      ? pipeline.webp({ quality })
      : pipeline.jpeg({ quality })).bytes()
    const clean = mediaType === 'image/webp' ? stripWebpMetadata(raw) : stripJpegMetadata(raw)
    const meta = inspectImageHeader(clean)
    if (meta === undefined) {
      throw new AttachmentError('Bun.Image produced unreadable output.', 'ATTACHMENT_WRITE_FAILED')
    }
    return { data: clean, mediaType, width: meta.width, height: meta.height }
  })
}
