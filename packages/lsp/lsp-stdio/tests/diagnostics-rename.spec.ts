import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import Lsp from '@deepseek-ai/dsh-lsp'
import * as stdio from '@deepseek-ai/dsh-lsp-stdio'
import { normalizeDiagnosticReport, normalizeDiagnostics, normalizeWorkspaceEdit } from '../src/translate.ts'

const fixtureServer = fileURLToPath(new URL('./fixture-server.ts', import.meta.url))
const range = { start: { line: 0, character: 6 }, end: { line: 0, character: 7 } }
const problem = { range, severity: 1, message: 'wrong', code: 2322, source: 'fake' }
const found = { range, severity: 'error', message: 'wrong', code: '2322', source: 'fake' }

let root: string
let ws: string
let received: string
let ctx: Context

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'lsp-diag-')))
  ws = join(root, 'ws')
  received = join(root, 'received')
  await mkdir(ws)
  await writeFile(join(ws, 'a.ts'), 'const x = 1\n')
  ctx = new Context()
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(Lsp)
})

afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

async function serve(env: Record<string, unknown>): Promise<void> {
  await ctx.plugin(stdio, { servers: { fake: {
    command: process.execPath, args: [fixtureServer], extensionToLanguage: { '.ts': 'typescript' }, shutdownTimeoutMs: 200, killGraceMs: 200,
    env: {
      LSP_FAKE_RECEIVED_MARKER: received,
      ...Object.fromEntries(Object.entries(env).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)])),
    },
  } } })
}

const file = { filePath: 'a.ts', get workspaceRoot() { return ws } }
const rename = () => ctx.lsp.rename({ filePath: 'a.ts', workspaceRoot: ws, position: { line: 0, character: 6 }, newName: 'y' })

async function messages(method: string): Promise<{ params: Record<string, unknown> }[]> {
  return (await readFile(received, 'utf8')).trim().split('\n')
    .map(line => JSON.parse(line) as { method: string; params: Record<string, unknown> }).filter(message => message.method === method)
}

describe('published diagnostics', () => {
  it('returns the report about the text it opened, and ignores every other', async () => {
    await serve({ LSP_FAKE_PUBLISH: [
      // What servers send when a document closes, and a report about earlier text.
      { uri: 'file:///a.ts', diagnostics: [] }, { uri: 'file:///a.ts', version: 0, diagnostics: [] },
      { uri: 'file:///a.ts', version: 'open', diagnostics: [problem] },
    ] })
    await expect(ctx.lsp.diagnose(file)).resolves.toEqual([found])
    await expect(ctx.lsp.diagnose(file)).resolves.toEqual([found])
    const opened = (await messages('textDocument/didOpen')).map(({ params }) => (params.textDocument as { version: number }).version)
    expect(opened).toEqual([1, 2])
    expect(await messages('textDocument/didClose')).toHaveLength(2)
  })

  it('waits until the caller gives up when no report names the version, and stays usable', async () => {
    await serve({ LSP_FAKE_PUBLISH: [{ uri: 'file:///a.ts', diagnostics: [] }], LSP_FAKE_CAPS: { renameProvider: true } })
    await expect(ctx.lsp.diagnose(file, AbortSignal.timeout(400))).rejects.toThrow()
    await expect(rename()).resolves.toEqual([])
    expect(await messages('initialize')).toHaveLength(1)
  })

  it('fails when the server dies before it reports, after one retry', async () => {
    await serve({ LSP_FAKE_CRASH_ON_OPEN: '1' })
    await expect(ctx.lsp.diagnose(file)).rejects.toMatchObject({ code: 'LSP_SERVER_EXITED' })
    expect(await messages('initialize')).toHaveLength(2)
  })
})

describe('pulled diagnostics', () => {
  it('asks a server that can answer', async () => {
    await serve({ LSP_FAKE_CAPS: { diagnosticProvider: {} }, LSP_FAKE_DIAGNOSTIC: { kind: 'full', items: [problem] } })
    await expect(ctx.lsp.diagnose(file)).resolves.toEqual([found])
  })

  it('normalizes severities, codes, and rejects what is not a full report', () => {
    expect(normalizeDiagnostics([{ range, message: 'a' }, { range, message: 'b', severity: 2, code: 'x' }, { range, message: 'c', severity: 3 }, { range, message: 'd', severity: 4 }]))
      .toEqual([{ range, message: 'a', severity: 'error' }, { range, message: 'b', severity: 'warning', code: 'x' }, { range, message: 'c', severity: 'information' }, { range, message: 'd', severity: 'hint' }])
    for (const payload of [null, undefined, 'x', {}, { kind: 'unchanged', resultId: '1' }, { kind: 'full' }, { kind: 'full', items: [null] }, { kind: 'full', items: [{ range }] }, { kind: 'full', items: [{ message: 'x' }] }]) {
      expect(() => normalizeDiagnosticReport(payload)).toThrow(expect.objectContaining({ code: 'LSP_MALFORMED_RESPONSE' }))
    }
  })
})

describe('rename', () => {
  const edit = { range, newText: 'y' }

  it('returns the edits and writes nothing', async () => {
    await serve({ LSP_FAKE_CAPS: { renameProvider: true }, LSP_FAKE_RENAME: { changes: { 'file:///a.ts': [edit] } } })
    await expect(rename()).resolves.toEqual([{ uri: 'file:///a.ts', edits: [edit] }])
    expect((await messages('textDocument/rename'))[0]?.params).toMatchObject({ position: { line: 0, character: 6 }, newName: 'y' })
    await expect(readFile(join(ws, 'a.ts'), 'utf8')).resolves.toBe('const x = 1\n')
  })

  it('fails on a server without rename', async () => {
    await serve({ LSP_FAKE_CAPS: { renameProvider: false } })
    await expect(rename()).rejects.toMatchObject({ code: 'LSP_UNSUPPORTED_OPERATION' })
  })

  it('normalizes both encodings, and refuses file operations and malformed edits', () => {
    expect(normalizeWorkspaceEdit(null)).toEqual([])
    expect(normalizeWorkspaceEdit({})).toEqual([])
    expect(normalizeWorkspaceEdit({ changes: { 'file:///old': [edit] }, documentChanges: [{ textDocument: { uri: 'file:///a', version: null }, edits: [edit] }] }))
      .toEqual([{ uri: 'file:///a', edits: [edit] }])
    expect(() => normalizeWorkspaceEdit({ documentChanges: [{ kind: 'rename', oldUri: 'a', newUri: 'b' }] })).toThrow(expect.objectContaining({ code: 'LSP_UNSUPPORTED_OPERATION' }))
    for (const payload of [undefined, 'x', { changes: 1 }, { changes: { a: 1 } }, { changes: { a: [{ range }] } }, { documentChanges: [1] }, { documentChanges: [{ textDocument: {}, edits: [] }] }]) {
      expect(() => normalizeWorkspaceEdit(payload)).toThrow(expect.objectContaining({ code: 'LSP_MALFORMED_RESPONSE' }))
    }
  })
})

describe('files that changed on disk', () => {
  const changes = [{ uri: 'file:///b.ts', type: 'created' }, { uri: 'file:///c.ts', type: 'changed' }, { uri: 'file:///d.ts', type: 'deleted' }] as const

  it('reach a running server before the next query', async () => {
    await serve({ LSP_FAKE_CAPS: { diagnosticProvider: true }, LSP_FAKE_DIAGNOSTIC: { kind: 'full', items: [] } })
    await ctx.lsp.diagnose(file)
    await ctx.lsp.filesChanged(ws, changes)
    await ctx.lsp.diagnose(file)
    const order = (await readFile(received, 'utf8')).trim().split('\n').map(line => (JSON.parse(line) as { method: string }).method)
    expect(order.lastIndexOf('textDocument/didOpen')).toBeGreaterThan(order.indexOf('workspace/didChangeWatchedFiles'))
    expect((await messages('workspace/didChangeWatchedFiles'))[0]?.params)
      .toEqual({ changes: [{ uri: 'file:///b.ts', type: 1 }, { uri: 'file:///c.ts', type: 2 }, { uri: 'file:///d.ts', type: 3 }] })
  })

  it('start no server, and an empty list sends nothing', async () => {
    await serve({ LSP_FAKE_CAPS: { diagnosticProvider: true }, LSP_FAKE_DIAGNOSTIC: { kind: 'full', items: [] } })
    await ctx.lsp.filesChanged(ws, changes)
    await expect(readFile(received, 'utf8')).rejects.toThrow()
    await ctx.lsp.diagnose(file)
    await ctx.lsp.filesChanged(ws, [])
    await ctx.lsp.diagnose(file)
    await expect(messages('workspace/didChangeWatchedFiles')).resolves.toEqual([])
  })

  it('leave a broken server to the next query', async () => {
    await serve({ LSP_FAKE_CAPS: { diagnosticProvider: true }, LSP_FAKE_DIAGNOSTIC: { kind: 'full', items: [] }, LSP_FAKE_EXIT_AFTER_REPLY: '1' })
    await ctx.lsp.diagnose(file)
    await new Promise(resolve => setTimeout(resolve, 200))
    await ctx.lsp.filesChanged(ws, changes)
    await expect(ctx.lsp.diagnose(file)).resolves.toEqual([])
  })

  it('stop waiting when the caller gives up', async () => {
    await serve({ LSP_FAKE_HANG: '1' })
    const stop = new AbortController()
    const hanging = ctx.lsp.query({ operation: 'hover', ...file, workspaceRoot: ws, position: { line: 0, character: 0 } }, stop.signal)
    const notice = ctx.lsp.filesChanged(ws, changes, AbortSignal.timeout(100))
    await expect(notice).rejects.toThrow()
    stop.abort(new Error('done'))
    await expect(hanging).rejects.toThrow('done')
  })
})
