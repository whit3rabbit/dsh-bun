/** The `bun:ffi` lock runs in a real Bun process; the native addon in this process is the independent second holder. */

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tryLockExclusive } from '@deepseek-ai/node-addon-system/flock'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const module = fileURLToPath(new URL('../src/bun-flock.ts', import.meta.url))

describe.skipIf(process.platform === 'win32')('tryLockExclusiveBun', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'dsh-bun-flock-')) })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  /** Lock `fd` in Bun, print the outcome, and hold the lock until stdin closes. */
  function lockInBun(fd: string) {
    const child = spawn('bun', ['-e', `
      const { openSync } = require('node:fs')
      const { tryLockExclusiveBun } = await import(${JSON.stringify(module)})
      const outcome = await tryLockExclusiveBun(${fd}).then(() => ({ locked: true }), ({ code, errno, syscall }) => ({ code, errno, syscall }))
      console.log(JSON.stringify(outcome))
      for await (const _ of process.stdin) {}
    `], { stdio: ['pipe', 'pipe', 'inherit'] })
    const exited = once(child, 'exit')
    return {
      outcome: once(child.stdout, 'data').then(([data]) => JSON.parse(String(data)) as Record<string, unknown>),
      close: async () => { child.stdin.end(); await exited },
    }
  }

  it('excludes the native addon while held, reports contention, and releases on exit', async () => {
    const path = join(root, 'session.lock')
    const file = await open(path, 'w')
    const openInBun = `openSync(${JSON.stringify(path)}, 'r+')`
    try {
      const holder = lockInBun(openInBun)
      try {
        expect(await holder.outcome).toEqual({ locked: true })
        await expect(tryLockExclusive(file.fd)).rejects.toMatchObject({ code: 'EAGAIN' })
      } finally { await holder.close() }

      await tryLockExclusive(file.fd)
      const contender = lockInBun(openInBun)
      try {
        expect(await contender.outcome).toEqual({ code: 'EAGAIN', errno: process.platform === 'darwin' ? 35 : 11, syscall: 'flock' })
      } finally { await contender.close() }
    } finally { await file.close() }
  })

  it('rejects an invalid descriptor instead of granting the lock', async () => {
    const attempt = lockInBun('9999')
    try {
      expect(await attempt.outcome).toEqual({ code: 'EBADF', errno: 9, syscall: 'flock' })
    } finally { await attempt.close() }
  })
})
