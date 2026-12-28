/**
 * Tests for the writable-root derivation: the mode's meaning as a canonical
 * allow-list. Pinned here so the fs fence and the Seatbelt profile — both
 * deriving from `writableRoots` — cannot drift, and so the workspace-plus-
 * additional set stays one shared derivation across backend dialects.
 */

import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { canonicalPath, deniedReadPaths, remoteSandboxPolicy, workspaceWritableRoots, writableRoots } from '@deepseek-ai/dsh-sandbox'

/** Every temp root created by this file, removed after each test. */
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('canonicalPath', () => {
  it('resolves symlinks (an existing path realpaths)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-roots-'))
    roots.push(dir)
    expect(canonicalPath(dir)).toBe(realpathSync.native(dir))
  })

  it('returns the spelling as-is when the path cannot be resolved (conservative — matches nothing until it exists)', () => {
    expect(canonicalPath('/does/not/exist/anywhere-xyz')).toBe('/does/not/exist/anywhere-xyz')
  })
})

describe('workspaceWritableRoots', () => {
  it('workspace-write grants only the workspace when no extra root is configured', () => {
    const ws = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-ws-')))
    roots.push(ws)
    expect(workspaceWritableRoots({ mode: 'workspace-write', workspaceRoot: ws })).toEqual([ws])
    // A trailing separator names the same directory.
    expect(workspaceWritableRoots({ mode: 'workspace-write', workspaceRoot: `${ws}${sep}` })).toEqual([ws])
  })

  it('rejects a workspace root that a link, or a link in place of a parent, resolves elsewhere', () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-ws-')))
    roots.push(base)
    const outside = join(base, 'outside')
    const parent = join(base, 'parent')
    const ws = join(parent, 'ws')
    mkdirSync(join(outside, 'ws'), { recursive: true })
    mkdirSync(ws, { recursive: true })
    const derive = (mode: 'read-only' | 'workspace-write') => workspaceWritableRoots({ mode, workspaceRoot: ws })
    expect(derive('workspace-write')).toEqual([ws])

    renameSync(ws, join(base, 'moved'))
    symlinkSync(outside, ws, 'junction')
    expect(() => derive('workspace-write')).toThrow(expect.objectContaining({ code: 'SANDBOX_INVALID_ROOT' }))
    expect(() => derive('workspace-write')).toThrow(`Invalid sandbox workspace root ${JSON.stringify(ws)}: it resolves to ${JSON.stringify(outside)}`)
    expect(derive('read-only')).toEqual([])

    renameSync(parent, join(base, 'moved-parent'))
    symlinkSync(outside, parent, 'junction')
    expect(() => derive('workspace-write')).toThrow(JSON.stringify(join(outside, 'ws')))
  })

  it('keeps the spelling of a workspace root that does not exist', () => {
    expect(workspaceWritableRoots({ mode: 'workspace-write', workspaceRoot: '/does/not/exist/anywhere-xyz' })).toEqual(['/does/not/exist/anywhere-xyz'])
  })

  it('workspace-write deduplicates physical extra directories and rejects symlink aliases', () => {
    const ws = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-ws-')))
    const extra = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-extra-')))
    const alias = join(ws, 'alias')
    symlinkSync(extra, alias, 'dir')
    roots.push(ws, extra)
    const grants = workspaceWritableRoots({
      mode: 'workspace-write',
      workspaceRoot: ws,
      additionalWritableRoots: [extra, extra],
    })
    expect(grants).toEqual([realpathSync.native(ws), realpathSync.native(extra)])
    expect(() => workspaceWritableRoots({ mode: 'workspace-write', workspaceRoot: ws, additionalWritableRoots: [alias] }))
      .toThrow('use the physical directory path')
  })

  it.skipIf(process.platform !== 'win32')('accepts Windows casing and separator differences and retains the canonical directory identity', () => {
    const ws = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-roots-')))
    roots.push(ws)
    const extra = join(ws, 'Memory')
    mkdirSync(extra)
    const alias = join(ws, 'memory').replaceAll('\\', '/')
    const physical = realpathSync.native(extra)
    expect(alias).not.toBe(physical)
    const grants = workspaceWritableRoots({
      mode: 'workspace-write', workspaceRoot: ws, additionalWritableRoots: [alias, extra],
    })
    expect(grants).toEqual([ws, physical])
  })

  it('rejects invalid extra roots and checks them again on each call', () => {
    const ws = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-roots-')))
    roots.push(ws)
    const file = join(ws, 'file.txt')
    const extra = join(ws, 'extra')
    writeFileSync(file, 'file')
    for (const path of [file, join(file, 'child'), extra]) {
      expect(() => workspaceWritableRoots({ mode: 'workspace-write', workspaceRoot: ws, additionalWritableRoots: [path] }))
        .toThrow('Invalid additional writable directory')
    }
    const policy = { mode: 'workspace-write' as const, workspaceRoot: ws, additionalWritableRoots: [extra] }
    mkdirSync(extra)
    expect(workspaceWritableRoots(policy)).toEqual([ws, extra])
    rmSync(extra, { recursive: true })
    expect(() => workspaceWritableRoots(policy)).toThrow('cannot read the directory')
  })

  it('reports inspection failures that do not establish a missing or non-directory path', () => {
    const inspect = vi.spyOn(realpathSync, 'native').mockImplementationOnce(() => {
      throw Object.assign(new Error('access denied'), { code: 'EACCES' })
    })
    try {
      expect(() => workspaceWritableRoots({ mode: 'workspace-write', workspaceRoot: '/workspace', additionalWritableRoots: ['/private'] }))
        .toThrow('cannot read the directory')
    } finally { inspect.mockRestore() }
  })

  it('read-only grants nothing even when extra roots are carried on the policy', () => {
    expect(workspaceWritableRoots({ mode: 'read-only', workspaceRoot: '/ws', additionalWritableRoots: ['/extra'] })).toEqual([])
    expect(writableRoots({ mode: 'read-only', workspaceRoot: '/ws', additionalWritableRoots: ['/extra'] })).toEqual([])
  })
})

describe('writableRoots', () => {
  it('read-only grants nothing', () => {
    expect(writableRoots({ mode: 'read-only', workspaceRoot: process.cwd() })).toEqual([])
  })

  it('workspace-write grants the workspace root plus the platform temp areas, canonical and deduplicated', () => {
    const ws = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-ws-')))
    roots.push(ws)
    const writable = writableRoots({ mode: 'workspace-write', workspaceRoot: ws })
    expect(writable).toContain(realpathSync.native(ws))
    expect(writable).toContain(canonicalPath('/tmp'))
    expect(writable).toContain(realpathSync.native(tmpdir()))
    // Deduplicated after canonicalization (/tmp and os.tmpdir() may coincide).
    expect(new Set(writable).size).toBe(writable.length)
  })

  it('workspace-write includes an explicit extra directory beside the temp areas', () => {
    const ws = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-ws-')))
    const extra = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-extra-')))
    roots.push(ws, extra)
    expect(writableRoots({
      mode: 'workspace-write',
      workspaceRoot: ws,
      additionalWritableRoots: [extra],
    })).toContain(realpathSync.native(extra))
  })
})

describe('deniedReadPaths', () => {
  it('returns empty when absent or empty, canonicalizes and deduplicates absolute entries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-deny-'))
    const link = join(dir, 'alias')
    const real = join(dir, 'real')
    mkdirSync(real)
    symlinkSync(real, link, 'dir')
    roots.push(dir)
    expect(deniedReadPaths({ mode: 'read-only', workspaceRoot: dir })).toEqual([])
    expect(deniedReadPaths({ mode: 'read-only', workspaceRoot: dir, denyReadPaths: [] })).toEqual([])
    expect(deniedReadPaths({
      mode: 'workspace-write',
      workspaceRoot: dir,
      denyReadPaths: [real, link, '/does/not/exist/secret-xyz'],
    })).toEqual([realpathSync.native(real), '/does/not/exist/secret-xyz'])
  })

  it('rejects relative paths and NUL bytes with SANDBOX_INVALID_ROOT', () => {
    expect(() => deniedReadPaths({ mode: 'read-only', workspaceRoot: '/ws', denyReadPaths: ['relative/secret'] }))
      .toThrow(expect.objectContaining({ code: 'SANDBOX_INVALID_ROOT' }))
    expect(() => deniedReadPaths({ mode: 'read-only', workspaceRoot: '/ws', denyReadPaths: ['/bad\0path'] }))
      .toThrow(expect.objectContaining({ code: 'SANDBOX_INVALID_ROOT' }))
  })
})

describe('remoteSandboxPolicy', () => {
  it('preserves network while dropping host-local denyReadPaths and additionalWritableRoots', async () => {
    const result = await remoteSandboxPolicy(
      { mode: 'workspace-write', workspaceRoot: '/local', additionalWritableRoots: ['/extra'], denyReadPaths: ['/secret'], network: 'none' },
      '/remote',
      () => Promise.resolve('/default'),
    )
    expect(result).toEqual({ mode: 'workspace-write', workspaceRoot: '/remote', network: 'none' })
    expect(await remoteSandboxPolicy(
      { mode: 'read-only', workspaceRoot: '/local', denyReadPaths: ['/secret'], network: 'none' },
      undefined,
      () => Promise.resolve('/default'),
    )).toEqual({ mode: 'read-only', workspaceRoot: '/default', network: 'none' })
  })
})
