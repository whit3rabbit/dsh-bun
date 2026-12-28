import { describe, expect, test } from 'bun:test'
import sharp from 'sharp'
import {
  bunDetectImage,
  bunEncodingLadder,
  bunProbeImage,
  inspectImageHeader,
  stripJpegMetadata,
  stripWebpMetadata,
} from '../src/bun-image.ts'
import { encodeFirstWithinLimit, isExhaustedEncoding } from '../src/encoding.ts'

async function raster(format: 'png' | 'jpeg' | 'webp' | 'gif', width = 6, height = 4, alpha = false): Promise<Uint8Array> {
  return new Uint8Array(await sharp({
    create: { width, height, channels: alpha ? 4 : 3, background: { r: 12, g: 200, b: 64, alpha: alpha ? 0.5 : 1 } },
  }).toFormat(format).toBuffer())
}

describe('Bun.Image fallback backend', () => {
  test('detects PNG, JPEG, WebP, and GIF dimensions, alpha, animation, and metadata', async () => {
    for (const [format, mediaType] of [
      ['png', 'image/png'],
      ['jpeg', 'image/jpeg'],
      ['webp', 'image/webp'],
      ['gif', 'image/gif'],
    ] as const) {
      const detected = await bunDetectImage(await raster(format, 5, 3))
      expect(detected).toMatchObject({ mediaType, width: 5, height: 3, animated: false, depth: 'uchar', space: 'srgb' })
    }

    const alphaPng = await raster('png', 5, 3, true)
    expect(bunProbeImage(alphaPng).hasAlpha).toBe(true)

    const p16 = new Uint8Array(await sharp({
      create: { width: 4, height: 3, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } },
    }).toColourspace('rgb16').png().toBuffer())
    expect(inspectImageHeader(p16)).toMatchObject({ depth: 'ushort', space: 'rgb16', hasAlpha: true })

    const header = Buffer.from('47494638396101000100800000000000ffffff', 'hex')
    const frame = Buffer.from('21f90401000000002c0000000001000100000202440100', 'hex')
    const twoFrameGif = Uint8Array.from(Buffer.concat([header, frame, frame, Buffer.from('3b', 'hex')]))
    expect(inspectImageHeader(twoFrameGif)).toMatchObject({ mediaType: 'image/gif', animated: true })

    const oriented = new Uint8Array(await sharp({
      create: { width: 8, height: 4, channels: 3, background: { r: 1, g: 2, b: 3 } },
    }).jpeg().withMetadata({ orientation: 6 }).toBuffer())
    expect(inspectImageHeader(oriented)).toMatchObject({
      mediaType: 'image/jpeg', width: 4, height: 8, carriesMetadata: true,
    })

    const profiled = new Uint8Array(await sharp({
      create: { width: 4, height: 2, channels: 3, background: { r: 1, g: 2, b: 3 } },
    }).png().withIccProfile('p3').toBuffer())
    expect(inspectImageHeader(profiled)).toMatchObject({ carriesMetadata: true })
  })

  test('rejects malformed data, truncated PNGs, and limit violations', async () => {
    await expect(bunDetectImage(Uint8Array.of(1, 2, 3))).rejects.toMatchObject({ code: 'INVALID_IMAGE' })
    const png = await raster('png', 8, 6)
    await expect(bunDetectImage(png.subarray(0, 62))).rejects.toMatchObject({ code: 'INVALID_IMAGE' })
    await expect(bunDetectImage(png, { maxPixels: 10 })).rejects.toMatchObject({ code: 'IMAGE_TOO_MANY_PIXELS' })
    await expect(bunDetectImage(png, { maxDimension: 7 })).rejects.toMatchObject({ code: 'IMAGE_DIMENSION_TOO_LARGE' })
  })

  test('applies the EXIF orientation it then removes', async () => {
    const red = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'red' } }).png().toBuffer()
    const rotated = new Uint8Array(await sharp({ create: { width: 80, height: 40, channels: 3, background: 'blue' } })
      .composite([{ input: red, left: 0, top: 0 }]).jpeg().withMetadata({ orientation: 8 }).toBuffer())
    const [encode] = bunEncodingLadder(rotated, {}, false)
    const encoded = await encode!()
    expect(encoded).toMatchObject({ width: 40, height: 80 })
    const pixels = await sharp(encoded.data).raw().toBuffer()
    expect(pixels[2]).toBeGreaterThan(200) // Blue at the top, red at the bottom.
    expect(pixels.at(-3)).toBeGreaterThan(200)
  })

  test('derives the omitted side of a landscape or portrait image and never enlarges', async () => {
    for (const [width, height, size, expected] of [
      [300, 200, { width: 150 }, { width: 150, height: 100 }],
      [200, 300, { height: 150 }, { width: 100, height: 150 }],
      [200, 300, { height: 900 }, { width: 200, height: 300 }],
    ] as const) {
      const [encode] = bunEncodingLadder(await raster('png', width, height), size, false)
      expect(await encode!()).toMatchObject(expected)
    }
  })

  test('encodes resized opaque JPEG and alpha WebP without retained metadata', async () => {
    const p3Png = new Uint8Array(await sharp({
      create: { width: 10, height: 6, channels: 3, background: { r: 20, g: 120, b: 220 } },
    }).png().withIccProfile('p3').toBuffer())
    const jpegResult = await encodeFirstWithinLimit(bunEncodingLadder(p3Png, { width: 5, height: 3 }, false), 1_000_000)
    const jpeg = isExhaustedEncoding(jpegResult) ? jpegResult.smallest : jpegResult
    expect(jpeg.mediaType).toBe('image/jpeg')
    expect(jpeg.width).toBe(5)
    expect(jpeg.height).toBe(3)
    expect(inspectImageHeader(jpeg.data)).toMatchObject({ carriesMetadata: false })
    expect(inspectImageHeader(stripJpegMetadata(jpeg.data))).toMatchObject({ carriesMetadata: false })

    const alphaPng = await raster('png', 10, 6, true)
    const webpResult = await encodeFirstWithinLimit(bunEncodingLadder(alphaPng, { width: 5 }, true), 1_000_000)
    const webp = isExhaustedEncoding(webpResult) ? webpResult.smallest : webpResult
    expect(webp.mediaType).toBe('image/webp')
    expect(webp.width).toBe(5)
    expect(webp.height).toBe(3)
    expect(inspectImageHeader(webp.data)).toMatchObject({ carriesMetadata: false, hasAlpha: true })
    expect(inspectImageHeader(stripWebpMetadata(webp.data))).toMatchObject({ carriesMetadata: false })
  })
})
