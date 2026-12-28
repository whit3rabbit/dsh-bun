/** What an installed browser contacts by itself. Skipped where none is installed. */

import { execFile } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { browser, executable, html, serve } from './installed-browser.ts'

const run = promisify(execFile)

/** Remote ends of the sockets that the processes of one browser hold, except those on this computer. */
async function outsideConnections(profileRoot: string): Promise<string[]> {
  const { stdout: processes } = await run('ps', ['-axwwo', 'pid=,ppid=,command='])
  const rows = processes.split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line)).filter(row => row !== null)
  const pids = new Set(rows.filter(([, , , command]) => command?.includes(profileRoot)).map(([, pid]) => pid))
  for (const [, pid, parent] of rows) if (pids.has(parent)) pids.add(pid)
  expect(pids.size).toBeGreaterThan(1)
  // It exits with 1 when a process has no socket.
  const { stdout } = await run('lsof', ['-nP', '-a', '-i', '-p', [...pids].join(','), '-Fn']).catch((error: unknown) => error as { stdout: string })
  return stdout.split('\n').filter(line => line.startsWith('n') && line.includes('->') && !/->(?:127\.0\.0\.1|\[::1\]):/u.test(line))
}

describe.skipIf(executable === undefined || process.platform === 'win32')('traffic of an installed browser', { retry: 0, timeout: 60_000 }, () => {
  it('contacts and looks up nothing public before the user allowed a public site', async () => {
    const lookups: string[] = []
    const site = await serve((_req, res) => { html(res, '<title>site</title><input><a href="https://public.test/">away</a>') })
    const { root, tabs, policy, refused, evaluate, go } = await browser({ onLookup: (host) => { lookups.push(host) } })
    const tab = await tabs.create()
    await go(tab, `http://localhost:${site}/`)
    // A page cannot make it happen either.
    await evaluate(tab, 'fetch("https://public.test/").catch(() => {})')
    const outside: string[] = []
    // Chromium makes its own requests within the first seconds.
    for (let second = 0; second < 12; second++) {
      outside.push(...await outsideConnections(root))
      await sleep(1_000)
    }
    expect(refused.map(({ authority }) => authority)).toContain('public.test:443')
    expect({ lookups, outside }).toEqual({ lookups: [], outside: [] })

    policy.grantSession('https://public.test', true)
    await evaluate(tab, 'fetch("https://public.test/").catch(() => {})')
    expect(lookups).toContain('public.test')
  })
})
