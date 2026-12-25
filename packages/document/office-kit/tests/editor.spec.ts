/** Runtime discovery and interactive editor document opening through the provider's Kit installation. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { ConverterOptions, RuntimeInfo } from '@deepseek-ai/libreoffice-kit'
import type { EditorDocument, OpenDocumentOptions } from '@deepseek-ai/libreoffice-kit/editor'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import OfficeKit, { Config } from '../src/index.ts'
import { resolveKitModule, type KitModuleResolution } from '../src/locate.ts'
import { expectDefaultOutputsUntouched } from './default-outputs.ts'
import { withoutExternalLinks } from '../src/external-links.ts'
import { archive } from './archive.ts'

const home = await vi.hoisted(async () => {
  const { mkdtemp } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  return mkdtemp(`${tmpdir()}/dsh-office-kit-editor-home-`)
})
vi.mock('@deepseek-ai/dsh-home-paths', async (original) => {
  const path = await import('node:path')
  return { ...await original<typeof import('@deepseek-ai/dsh-home-paths')>(), dshHomePath: (...segments: string[]) => path.join(home, ...segments) }
})
expectDefaultOutputsUntouched(home)

vi.mock('../src/locate.ts', async (original) => {
  const actual = await original<typeof import('../src/locate.ts')>()
  return { ...actual, resolveKitModule: vi.fn(actual.resolveKitModule) }
})

const kit = vi.hoisted(() => {
  class FakeConversionError extends Error {
    constructor(readonly code: string, message: string) {
      super(message)
      this.name = 'ConversionError'
    }
  }
  return {
    ConversionError: FakeConversionError,
    createConverter: vi.fn<(options?: ConverterOptions) => Promise<never>>(),
    discoverRuntime: vi.fn<(options?: ConverterOptions) => Promise<RuntimeInfo>>(),
    openDocument: vi.fn<(options: OpenDocumentOptions) => Promise<EditorDocument>>(),
  }
})
vi.mock('@deepseek-ai/libreoffice-kit', () => ({
  ConversionError: kit.ConversionError,
  createConverter: kit.createConverter,
  discoverRuntime: kit.discoverRuntime,
}))
vi.mock('@deepseek-ai/libreoffice-kit/editor', () => ({
  openDocument: kit.openDocument,
}))

const runtimeInfo: RuntimeInfo = {
  version: '0.2.4',
  backend: 'native',
  nativePreview: true,
  cliPath: '/kit/cli.js',
  nodeApiPath: '/kit/index.js',
}
const absentKit = Object.assign(new Error('Cannot find package'), { code: 'ERR_MODULE_NOT_FOUND' })
let ctx: Context

beforeEach(() => {
  vi.mocked(resolveKitModule).mockClear()
  ctx = new Context()
  kit.createConverter.mockReset().mockRejectedValue(new Error('Unexpected createConverter call'))
  kit.discoverRuntime.mockReset().mockResolvedValue(runtimeInfo)
  kit.openDocument.mockReset()
})
afterEach(async () => { await ctx.fiber.dispose() })

async function mount(config: Partial<Config> = {}): Promise<OfficeKit> {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'dsh-office-kit-editor-outputs-'))
  onTestFinished(() => rm(outputDirectory, { recursive: true, force: true }))
  await ctx.plugin(OfficeKit, { ...config, outputDirectory })
  return ctx.officeKit
}

function fakeDocument(): EditorDocument {
  const partial: Partial<EditorDocument> = { close: vi.fn(async () => {}) }
  return partial as EditorDocument
}

/** Report another operating system until the test ends. */
function onPlatform(name: NodeJS.Platform): void {
  const own = Object.getOwnPropertyDescriptor(process, 'platform')
  if (own === undefined) throw new Error('process.platform is not an own property')
  Object.defineProperty(process, 'platform', { ...own, value: name })
  onTestFinished(() => { Object.defineProperty(process, 'platform', own) })
}

function resolutionAt(index: number): Extract<KitModuleResolution, { kind: 'available' }> {
  const result = vi.mocked(resolveKitModule).mock.results[index]
  if (result?.type !== 'return' || result.value.kind !== 'available') throw new Error(`Expected available resolution at ${index}`)
  return result.value
}

it('discovers runtime metadata using the provider Kit engine resolver and reuses the loaded Kit module', async () => {
  const provider = await mount()
  expect(await provider.discoverRuntime()).toEqual(runtimeInfo)
  expect(vi.mocked(resolveKitModule).mock.calls[0]?.[0]()).toBe(import.meta.resolve('@deepseek-ai/libreoffice-kit'))
  expect(kit.discoverRuntime).toHaveBeenCalledExactlyOnceWith({ resolveEnginePackage: resolutionAt(0).resolveEnginePackage })
  expect(await provider.discoverRuntime()).toEqual(runtimeInfo)
  expect(resolveKitModule).toHaveBeenCalledOnce()
  expect(kit.createConverter).not.toHaveBeenCalled()
})

it.each([
  ['missing Kit', (): void => { vi.mocked(resolveKitModule).mockReturnValue({ kind: 'missing', error: absentKit }) }],
  ['unloadable Kit', (): void => {
    vi.mocked(resolveKitModule).mockReturnValue({
      kind: 'available', entry: new URL('./absent-kit.js', import.meta.url).href, resolveEnginePackage: () => { throw absentKit },
    })
  }],
  ['unavailable engine', (): void => {
    kit.discoverRuntime.mockRejectedValue(new kit.ConversionError('unavailable', 'missing native engine'))
  }],
] as const)('reports runtime discovery unavailable for %s and logs each distinct failure once', async (_label, arrange) => {
  arrange()
  onTestFinished(() => { vi.mocked(resolveKitModule).mockReset() })
  const warn = vi.fn()
  ctx.logger.warn = warn
  const provider = await mount()
  expect(await provider.discoverRuntime()).toBeUndefined()
  expect(await provider.discoverRuntime()).toBeUndefined()
  expect(warn).toHaveBeenCalledOnce()
})

it('propagates unexpected discovery failures and reports undefined after disposal', async () => {
  const provider = await mount()
  kit.discoverRuntime.mockRejectedValueOnce(new Error('broken discovery'))
  await expect(provider.discoverRuntime()).rejects.toThrow('broken discovery')
  kit.discoverRuntime.mockRejectedValueOnce(new kit.ConversionError('failed', 'engine crashed'))
  await expect(provider.discoverRuntime()).rejects.toThrow('engine crashed')
  await ctx.fiber.dispose()
  expect(await provider.discoverRuntime()).toBeUndefined()
})

it('opens an interactive document lazily with provider font/archive settings, caller overrides, and the anchored engine resolver', async () => {
  const fontDirectories = [join(home, 'fonts')]
  const fontFallbacks = [['sans-serif', 'Arial']]
  const provider = await mount({
    fontDirectories, fontFallbacks, maxArchiveEntries: 64, maxUncompressedBytes: 8192,
    maxFontFiles: 16, maxFontFileBytes: 4096, maxLoadedFontBytes: 8192,
    maxInputBytes: 1024, maxOutputBytes: 2048, timeoutMs: 5000,
  })
  const first = fakeDocument(), second = fakeDocument()
  kit.openDocument.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const onProgress = vi.fn()
  const request = {
    bytes: archive([['a', '1']]), format: 'docx' as const, renderBackend: 'ganesh' as const, onProgress,
    options: { maxInputBytes: 4096, maxOutputBytes: 16384, timeoutMs: 9000 },
  }
  expect(await provider.openDocument(request)).toBe(first)
  expect(vi.mocked(resolveKitModule).mock.calls[0]?.[0]()).toBe(import.meta.resolve('@deepseek-ai/libreoffice-kit'))
  expect(vi.mocked(resolveKitModule).mock.calls[1]?.[0]()).toBe(import.meta.resolve('@deepseek-ai/libreoffice-kit/editor'))
  expect(kit.openDocument).toHaveBeenCalledExactlyOnceWith({
    ...request, bytes: withoutExternalLinks(request.bytes),
    options: {
      fontDirectories, fontFallbacks, maxArchiveEntries: 64, maxUncompressedBytes: 8192,
      maxFontFiles: 16, maxFontFileBytes: 4096, maxLoadedFontBytes: 8192, maxImageResolution: 192,
      maxInputBytes: 4096, maxOutputBytes: 16384, timeoutMs: 9000,
      resolveEnginePackage: resolutionAt(0).resolveEnginePackage,
    },
  })
  expect(await provider.openDocument({ bytes: archive([]), format: 'xlsx' })).toBe(second)
  expect(resolveKitModule).toHaveBeenCalledTimes(2)
  expect(kit.createConverter).not.toHaveBeenCalled()
})

it.each([
  ['missing editor', (): KitModuleResolution => ({ kind: 'missing', error: absentKit })],
  ['unloadable editor', (): KitModuleResolution => ({
    kind: 'available', entry: new URL('./absent-editor.js', import.meta.url).href, resolveEnginePackage: () => { throw absentKit },
  })],
] as const)('rejects openDocument as unavailable for %s and retries once available', async (_label, failure) => {
  const warn = vi.fn()
  ctx.logger.warn = warn
  const provider = await mount()
  const realResolve = vi.mocked(resolveKitModule).getMockImplementation()!
  vi.mocked(resolveKitModule)
    .mockImplementationOnce(realResolve)
    .mockReturnValueOnce(failure())
    .mockImplementationOnce(realResolve)
  const doc = fakeDocument()
  kit.openDocument.mockResolvedValueOnce(doc)
  await expect(provider.openDocument({ bytes: archive([]), format: 'docx' })).rejects.toMatchObject({
    name: 'OfficeKitError', code: 'unavailable',
  })
  expect(warn).toHaveBeenCalledOnce()
  expect(await provider.openDocument({ bytes: archive([]), format: 'docx' })).toBe(doc)
})

it('rejects openDocument on caller cancellation or provider disposal before starting the native engine', async () => {
  const provider = await mount()
  const reason = new Error('tab closed')
  await expect(provider.openDocument({
    bytes: Uint8Array.of(1), format: 'pptx', signal: AbortSignal.abort(reason),
  })).rejects.toBe(reason)
  expect(resolveKitModule).not.toHaveBeenCalled()
  expect(kit.openDocument).not.toHaveBeenCalled()

  await ctx.fiber.dispose()
  await expect(provider.openDocument({ bytes: Uint8Array.of(1), format: 'pptx' })).rejects.toMatchObject({
    name: 'OfficeKitError', code: 'unavailable',
  })
  expect(kit.openDocument).not.toHaveBeenCalled()
})

it('gives the interactive engine a document without its external targets', async () => {
  const provider = await mount()
  kit.openDocument.mockResolvedValueOnce(fakeDocument())
  const rels = '<Relationships><Relationship Id="r" Type="t" Target="http://203.0.113.1/v.mp4" TargetMode="External"/></Relationships>'
  const bytes = archive([['ppt/_rels/presentation.xml.rels', rels]])
  await provider.openDocument({ bytes, format: 'pptx' })
  expect(kit.openDocument.mock.calls[0]![0].bytes).toEqual(withoutExternalLinks(bytes))
  await expect(provider.openDocument({ bytes: Uint8Array.of(1), format: 'pptx' })).rejects.toMatchObject({ code: 'invalid-document' })
  expect(kit.openDocument).toHaveBeenCalledOnce()
})

/** An engine that sleeps until its attempt is stopped. */
const stuck = ({ signal }: OpenDocumentOptions): Promise<EditorDocument> => new Promise((_resolve, reject) => {
  signal?.addEventListener('abort', () => { reject(signal.reason instanceof Error ? signal.reason : new Error('stopped')) }, { once: true })
})
const workbook = { bytes: archive([]), format: 'xlsx' } as const

it('opens a stuck workbook with a second attempt on macOS and stops the first', async () => {
  onPlatform('darwin')
  const provider = await mount({ workbookStallMs: 20 })
  const document = fakeDocument()
  kit.openDocument.mockImplementationOnce(stuck).mockResolvedValueOnce(document)
  const onProgress = vi.fn(), onSecondAttempt = vi.fn(() => { expect(kit.openDocument).toHaveBeenCalledOnce() })
  const controller = new AbortController()
  expect(await provider.openDocument({ ...workbook, onProgress, onSecondAttempt, signal: controller.signal })).toBe(document)
  expect(onSecondAttempt).toHaveBeenCalledOnce()
  const [first, second] = kit.openDocument.mock.calls.map(([options]) => options)
  expect(first?.signal?.aborted).toBe(true)
  expect(first?.onProgress).toBe(onProgress)
  expect(second).not.toHaveProperty('onProgress')
  for (const options of [first, second]) expect(options).not.toHaveProperty('onSecondAttempt')
  // The document stays open until its caller cancels.
  expect(second?.signal?.aborted).toBe(false)
  controller.abort()
  expect(second?.signal?.aborted).toBe(true)
})

it('keeps a slow first attempt and closes a second document that opens too late', async () => {
  onPlatform('darwin')
  const provider = await mount({ workbookStallMs: 10 })
  const closeDocument = vi.fn(async () => {}), closeLate = vi.fn(async () => {})
  const document = { ...fakeDocument(), close: closeDocument }, late = { ...fakeDocument(), close: closeLate }
  const second = Promise.withResolvers<EditorDocument>()
  const first = Promise.withResolvers<EditorDocument>()
  kit.openDocument.mockReturnValueOnce(first.promise).mockImplementationOnce(({ signal }) => {
    signal?.addEventListener('abort', () => { second.resolve(late) }, { once: true })
    first.resolve(document)
    return second.promise
  })
  expect(await provider.openDocument(workbook)).toBe(document)
  expect(closeLate).toHaveBeenCalledOnce()
  expect(closeDocument).not.toHaveBeenCalled()
  expect(kit.openDocument.mock.calls[0]?.[0].signal?.aborted).toBe(false)
})

it('reports the first error of a workbook that no attempt opens, and does not repeat a quick failure', async () => {
  onPlatform('darwin')
  const provider = await mount({ workbookStallMs: 10 })
  const quick = new Error('quick'), onSecondAttempt = vi.fn()
  kit.openDocument.mockRejectedValueOnce(quick)
  await expect(provider.openDocument({ ...workbook, onSecondAttempt })).rejects.toBe(quick)
  expect(kit.openDocument).toHaveBeenCalledOnce()
  expect(onSecondAttempt).not.toHaveBeenCalled()

  const controller = new AbortController()
  kit.openDocument.mockImplementationOnce(stuck).mockImplementationOnce((options) => {
    queueMicrotask(() => { controller.abort(new Error('closed')) })
    return stuck(options)
  })
  await expect(provider.openDocument({ ...workbook, signal: controller.signal })).rejects.toThrow('closed')
  expect(kit.openDocument).toHaveBeenCalledTimes(3)
})
