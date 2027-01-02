/** Site policy of a real browser. Skipped where none is installed. */

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { Screencast } from '../src/live-view.ts'
import { browser, executable, html, serve } from './installed-browser.ts'

describe.skipIf(executable === undefined)('installed browser', { retry: 0, timeout: 60_000 }, () => {
  it('keeps the page when a move is refused, and moves after a grant', async () => {
    const other = await serve((_req, res) => { html(res, '<title>other</title>') })
    const site = await serve((req, res) => {
      if (req.url === '/away') res.writeHead(302, { location: `http://other.test:${other}/` }).end()
      else html(res, '<title>site</title><p>here')
    })
    const { tabs, policy, evaluate, go } = await browser()
    policy.grantSession(`http://site.test:${site}`, true)
    const tab = await tabs.create()
    await go(tab, `http://site.test:${site}/`)
    expect(tab.info()).toMatchObject({ id: 't1', url: `http://site.test:${site}/`, status: 200 })

    await expect(go(tab, `http://other.test:${other}/`)).rejects.toMatchObject({ code: 'NEEDS_REQUEST_ACCESS' })
    await expect(go(tab, `http://site.test:${site}/away`)).rejects.toMatchObject({ code: 'NEEDS_REQUEST_ACCESS' })
    // The page is not on this computer as far as the user knows, so it may not use the permission for local sites.
    await evaluate(tab, `void (location.href = 'http://localhost:${other}/')`)
    await vi.waitFor(() => { expect(tab.refused).toMatchObject({ code: 'NEEDS_REQUEST_ACCESS', url: `http://localhost:${other}/` }) })
    expect(await evaluate(tab, 'document.body.innerText')).toBe('here')

    policy.grantSession(`http://other.test:${other}`, true)
    await go(tab, `http://site.test:${site}/away`)
    expect(tab.info()).toMatchObject({ url: `http://other.test:${other}/`, title: 'other' })
  })

  it('opens an http address as it was given', async () => {
    const { tabs, policy, go } = await browser()
    policy.grantSession('http://site.example.com', true)
    const tab = await tabs.create()
    // Whether anything answers on port 80 depends on the computer; an upgrade to https would need another permission.
    const outcome = await go(tab, 'http://site.example.com/').then(() => 'opened', (error: unknown) => (error as { code?: string }).code)
    expect(['opened', 'NAVIGATION_FAILED']).toContain(outcome)
    expect(tab.refused).toBeUndefined()
  })

  it('moves through history and reports a missing entry', async () => {
    const site = await serve((req, res) => { html(res, `<title>${req.url}</title>`) })
    const { tabs, go } = await browser()
    const tab = await tabs.create()
    await go(tab, `http://localhost:${site}/a`)
    await go(tab, `http://localhost:${site}/b`)
    await go(tab, `http://localhost:${site}/b#part`)
    const at = () => new URL(tab.url).pathname + new URL(tab.url).hash
    expect(at()).toBe('/b#part')
    await tabs.history(tab, 'back', 'load', 10_000)
    await tabs.history(tab, 'back', 'load', 10_000)
    expect(at()).toBe('/a')
    await tabs.history(tab, 'forward', 'load', 10_000)
    await tabs.history(tab, 'reload', 'load', 10_000)
    expect(at()).toBe('/b')
    await tabs.history(tab, 'forward', 'load', 10_000)
    await expect(tabs.history(tab, 'forward', 'load', 10_000)).rejects.toMatchObject({ code: 'NAVIGATION_FAILED' })
  })

  it('shows the new page to somebody who starts watching while it loads', async () => {
    const site = await serve((_req, res) => { html(res, '<body style="background:red">here') })
    const { tabs, go } = await browser()
    for (let delay = 0; delay < 30; delay++) {
      const tab = await tabs.create()
      let size = 0
      const cast = new Screencast(tabs, tab, 60)
      const loaded = go(tab, `http://localhost:${site}/`)
      await sleep(delay)
      const viewer = cast.join((picture) => {
        size = picture.length
        setTimeout(() => { viewer.ready() })
      })
      await loaded
      const expected = Buffer.from(String((await tabs.send(tab, 'Page.captureScreenshot', { format: 'jpeg', quality: 60 })).data), 'base64').length
      // A picture of the empty page before it is much smaller.
      await vi.waitFor(() => { expect(size, `joined after ${delay} ms`).toBeGreaterThan(expected * 0.8) }, 2_000)
      viewer.leave()
      await tabs.close(tab.id)
    }
  })

  it('judges a move to a page the browser prepared in advance', async () => {
    const purposes: unknown[] = []
    const site = await serve((req, res) => {
      if (req.url === '/next') purposes.push(req.headers['sec-purpose'])
      html(res, req.url === '/next'
        ? 'next'
        : '<script type=speculationrules>{"prerender":[{"urls":["/next"],"eagerness":"immediate"}]}</script>first')
    })
    const blockedOrigins: string[] = []
    const { tabs, evaluate, go } = await browser({ settings: { blockedOrigins } })
    const tab = await tabs.create()
    await go(tab, `http://localhost:${site}/`)
    await sleep(1_500)
    expect(purposes).toEqual([])
    blockedOrigins.push('localhost')
    await evaluate(tab, 'void (location.href = "/next")')
    await vi.waitFor(() => { expect(tab.refused).toMatchObject({ code: 'ORIGIN_BLOCKED' }) })
    expect(await evaluate(tab, 'document.body.innerText')).toBe('first')
  })

  it('records what a page logs, requests, and asks', async () => {
    const site = await serve((req, res) => {
      if (req.url === '/') html(res, '<script>console.warn("careful", 1, { a: 1 }); alert("hi"); fetch("/missing"); setTimeout(() => { throw new Error("boom") })</script>')
      else res.writeHead(404).end()
    })
    const { tabs, go } = await browser()
    const tab = await tabs.create()
    await go(tab, `http://localhost:${site}/`)
    await vi.waitFor(() => {
      expect(tab.dialogs).toEqual(['Dialog, dismissed automatically: alert: hi'])
      expect(tab.console).toContainEqual(expect.objectContaining({ level: 'warn', text: 'careful 1 Object' }))
      expect(tab.console).toContainEqual(expect.objectContaining({ level: 'error', text: expect.stringContaining('boom') as string }))
      expect(tab.network).toContainEqual(expect.objectContaining({ url: `http://localhost:${site}/missing`, status: 404, type: 'Fetch' }))
    })
  })

  // Such a page has no process before it may run.
  it('opens and judges pages without a link to their opener', async () => {
    let hits = 0
    const forbidden = await serve((_req, res) => { hits++; html(res, 'secret') })
    const site = await serve((_req, res) => { html(res, 'x') })
    const { tabs, evaluate, go } = await browser({ maxTabs: 3, ownPort: forbidden })
    const tab = await tabs.create()
    await go(tab, `http://localhost:${site}/`)
    const follow = (url: string) => evaluate(tab, `void Object.assign(document.createElement('a'), { href: '${url}', target: '_blank' }).click()`)
    await follow(`http://localhost:${forbidden}/`)
    await vi.waitFor(() => { expect(tabs.list()).toHaveLength(2) })
    await vi.waitFor(() => { expect(tabs.get('t2').refused).toMatchObject({ code: 'DSH_ORIGIN_BLOCKED' }) })
    await follow('/popup')
    await vi.waitFor(() => { expect(tabs.list().at(-1)?.url).toBe(`http://localhost:${site}/popup`) })
    await follow('/one-too-many')
    await sleep(500)
    expect(tabs.list()).toHaveLength(3)
    expect(await evaluate(tab, '1 + 1')).toBe(2)
    expect(hits).toBe(0)
  })

  it('limits tabs, including the ones pages open', async () => {
    const site = await serve((_req, res) => { html(res, 'x') })
    const { tabs, evaluate, go } = await browser({ maxTabs: 2 })
    const tab = await tabs.create()
    await go(tab, `http://localhost:${site}/`)
    await evaluate(tab, 'void window.open("/popup")')
    await vi.waitFor(() => { expect(tabs.list().map(entry => entry.url)).toEqual([`http://localhost:${site}/`, `http://localhost:${site}/popup`]) })
    await evaluate(tab, 'void window.open("/third")')
    await sleep(500)
    expect(tabs.list()).toHaveLength(2)
    await expect(tabs.create()).rejects.toMatchObject({ code: 'CDP_FAILED' })
    await tabs.close('t2')
    expect(() => tabs.get('t2')).toThrow(expect.objectContaining({ code: 'TAB_GONE' }))
    await tabs.close('t1')
    await expect(tabs.create()).resolves.toMatchObject({ url: 'about:blank' })
  })

  it('reports a vanished browser and deletes its profile', async () => {
    const { root, launched, tabs } = await browser()
    const tab = await tabs.create()
    const crashed = tabs.send(tab, 'Runtime.evaluate', { expression: 'new Promise(() => {})', awaitPromise: true })
    void launched.connection.send('Browser.crash').catch(() => {})
    await expect(crashed).rejects.toMatchObject({ code: 'BROWSER_DISCONNECTED' })
    await launched.close()
    expect(await readdir(join(root, 'profiles'))).toEqual([])
  })
})
