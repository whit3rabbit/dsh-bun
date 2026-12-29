/** Exact file contents for a caller that restores a turn: real git snapshots, renames, modes, and refusals. */
import { createHash } from 'node:crypto'
import { chmod, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as WorkspaceChanges from '../src/index.ts'
import { exactBytes } from '../src/git.ts'
import { endTurn, git, mutate, scratchDir, settle, startTurn, toolCall } from './support.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
})

const signal = new AbortController().signal

/** Run one turn in a directory and read the contents of every file it lists, by display path. */
async function turn(
  cwd: string,
  change: (run: { ctx: Context; session: Awaited<ReturnType<typeof createLiveSession>> }) => Promise<void>,
  config: Partial<WorkspaceChanges.Config> = {},
) {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(LocalFileSystem)
  await ctx.plugin(WorkspaceChanges, config as WorkspaceChanges.Config)
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('contents'), meta: { cwd } })
  startTurn(session, 1)
  await settle(ctx, session)
  await change({ ctx, session })
  toolCall(session, 1, 'bash', { command: 'true' })
  endTurn(session, 1)
  await settle(ctx, session)
  const seq = session.snapshotEvents().findLast(event => event.type === 'workspace/changes')!.seq
  const { files } = ctx.workspaceChanges.summary(session.id, seq)!
  const contents = new Map<string, Awaited<ReturnType<typeof ctx.workspaceChanges.contents>>>()
  for (const [index, file] of files.entries()) {
    contents.set(file.display, await ctx.workspaceChanges.contents(session.id, seq, index, signal))
  }
  return { ctx, session, seq, contents, root: await realpath(cwd) }
}

async function repository(files: Record<string, string | Uint8Array>): Promise<string> {
  const cwd = await scratchDir('dsh-contents-', cleanups)
  git(cwd, 'init', '-q', '-b', 'main')
  for (const [name, content] of Object.entries(files)) await writeFile(join(cwd, name), content)
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', 'init')
  return cwd
}

describe('contents', () => {
  it('serves the exact bytes of edited, created, deleted and renamed files, with paths and modes', async () => {
    const long = Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join('')
    const cwd = await repository({ 'edited.txt': '\uFEFFno final newline', 'gone.sh': 'echo\r\n', 'old.txt': long })
    await chmod(join(cwd, 'gone.sh'), 0o755)
    const { ctx, session, seq, contents, root } = await turn(cwd, async () => {
      await writeFile(join(cwd, 'edited.txt'), 'edited\n')
      await writeFile(join(cwd, 'new.txt'), 'new\n')
      await rm(join(cwd, 'gone.sh'))
      await rename(join(cwd, 'old.txt'), join(cwd, 'renamed.txt'))
    })
    const at = (name: string) => join(root, name)
    expect(Object.fromEntries(contents)).toEqual({
      'edited.txt': {
        kind: 'files',
        before: { path: at('edited.txt'), content: Buffer.from('\uFEFFno final newline'), executable: false },
        after: { path: at('edited.txt'), content: Buffer.from('edited\n'), executable: false },
      },
      'new.txt': { kind: 'files', before: { path: at('new.txt'), content: null }, after: { path: at('new.txt'), content: Buffer.from('new\n'), executable: false } },
      'gone.sh': { kind: 'files', before: { path: at('gone.sh'), content: Buffer.from('echo\r\n'), executable: process.platform !== 'win32' }, after: { path: at('gone.sh'), content: null } },
      'renamed.txt': {
        kind: 'files',
        before: { path: at('old.txt'), content: Buffer.from(long), executable: false },
        after: { path: at('renamed.txt'), content: Buffer.from(long), executable: false },
      },
    })
    expect(await ctx.workspaceChanges.contents(session.id, seq, 99, signal)).toBeUndefined()
    expect(await ctx.workspaceChanges.contents(session.id, seq + 1, 0, signal)).toBeUndefined()
    expect(await ctx.workspaceChanges.contents(brandString<SessionId>('elsewhere'), seq, 0, signal)).toBeUndefined()
    await expect(ctx.workspaceChanges.contents(session.id, seq, 0, AbortSignal.abort())).rejects.toThrow()
  })

  it('refuses binary, invalid UTF-8, oversized, linked, and converted files instead of serving other bytes', async () => {
    const cwd = await repository({
      'binary.dat': Uint8Array.of(0, 1), 'latin1.txt': Uint8Array.of(0x63, 0x61, 0x66, 0xe9, 0x0a),
      'large.txt': 'x'.repeat(200), 'ident.txt': '$Id$\n', 'plain.txt': 'plain\n', '.gitattributes': 'ident.txt ident\n',
    })
    const { contents } = await turn(cwd, async () => {
      await writeFile(join(cwd, 'binary.dat'), Uint8Array.of(0, 2))
      await writeFile(join(cwd, 'latin1.txt'), 'cafe\n')
      await writeFile(join(cwd, 'large.txt'), 'small\n')
      await writeFile(join(cwd, 'plain.txt'), 'changed\n')
      await symlink('plain.txt', join(cwd, 'link.txt'))
      // The attribute goes with the file, but it held when the snapshot was taken.
      await rm(join(cwd, 'ident.txt'))
      await writeFile(join(cwd, '.gitattributes'), '# none\n')
    }, { maxFileBytes: 100 })
    const reasons = Object.fromEntries([...contents].map(([name, found]) => [name, found?.kind === 'refused' ? found.reason : found?.kind]))
    expect(reasons).toEqual({
      '.gitattributes': 'files', 'binary.dat': 'binary', 'ident.txt': 'converted', 'large.txt': 'oversized',
      'latin1.txt': 'binary', 'link.txt': 'link', 'plain.txt': 'files',
    })
  })

  it('serves file-tool edits without a repository', async () => {
    const cwd = await realpath(await scratchDir('dsh-contents-plain-', cleanups))
    await writeFile(join(cwd, 'a.txt'), 'before')
    const { contents } = await turn(cwd, async ({ ctx, session }) => {
      await mutate(ctx, session, 1, 'edit', { file_path: 'a.txt' }, 'a.txt', () => writeFile(join(cwd, 'a.txt'), 'after'))
    })
    const path = join(cwd, 'a.txt')
    expect(contents.get('a.txt')).toEqual({ kind: 'files', before: { path, content: Buffer.from('before') }, after: { path, content: Buffer.from('after') } })
  })

  it('checks SHA-256 blob ids too', () => {
    const oid = createHash('sha256').update('blob 5\0text\n').digest('hex')
    expect(exactBytes('text\n', oid)).toEqual(Buffer.from('text\n'))
    expect(exactBytes('other\n', oid)).toBeNull()
  })
})
