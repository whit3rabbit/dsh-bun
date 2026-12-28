/** What a page can reach through a real browser. Skipped where none is installed. */

import { createSocket } from 'node:dgram'
import { setTimeout as sleep } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import { acceptWebSocket, browser, cleanups, executable, html, serve, type Setup } from './installed-browser.ts'

/** Every way a page or caller can try to reach one port. */
async function attack(setup: Setup): Promise<{ hits: Set<string>; pageWorked: unknown }> {
  const hits = new Set<string>()
  const forbidden = await serve((req, res) => {
    hits.add(`http ${req.url}`)
    res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': req.url?.includes('js') === true ? 'text/javascript' : 'text/html' }).end('/**/')
  }, (req, socket) => {
    hits.add(`ws ${req.url}`)
    acceptWebSocket(req, socket)
  }, () => { hits.add('tcp') })
  const udp = createSocket('udp4')
  udp.on('message', () => { hits.add('udp') })
  await new Promise<void>((resolve) => { udp.bind(forbidden, '127.0.0.1', resolve) })
  cleanups.push(() => new Promise<void>((resolve) => { udp.close(() => { resolve() }) }))

  const base = `http://127.0.0.1:${forbidden}`
  const jobs = (from: string): string => `for (const [n, h] of [['ip', '127.0.0.1'], ['name', 'localhost'], ['rebind', 'rebind.test']]) {
    fetch('http://' + h + ':${forbidden}/${from}-fetch-' + n, { mode: 'no-cors' }).catch(() => {})
    try { new WebSocket('ws://' + h + ':${forbidden}/${from}-ws-' + n) } catch {}
  }`
  const page = `<link rel=preconnect href="${base}"><link rel=prefetch href="${base}/prefetch"><img src="${base}/img">
    <script src="${base}/js"></script><iframe src="${base}/iframe"></iframe><iframe src="/redirect?iframe-redirect"></iframe><script>
    ${jobs('page')}
    fetch('/redirect?fetch-redirect', { mode: 'no-cors' }).catch(() => {}); navigator.sendBeacon('${base}/beacon'); new EventSource('${base}/sse')
    new Worker('/worker.js'); new SharedWorker('/shared.js'); navigator.serviceWorker.register('/sw.js').catch(() => {})
    const ice = [{ urls: 'stun:127.0.0.1:${forbidden}' }, ...['tcp', 'udp'].map(t => (
      { urls: 'turn:127.0.0.1:${forbidden}?transport=' + t, username: 'a', credential: 'b' }))]
    const peer = new RTCPeerConnection({ iceServers: ice }); peer.createDataChannel('x'); peer.createOffer().then(o => peer.setLocalDescription(o))
    try { new WebTransport('https://127.0.0.1:${forbidden}/wt').ready.catch(() => {}) } catch {}
    window.socketOpen = false; new WebSocket('ws://' + location.host + '/ok').onopen = () => { window.socketOpen = true }
    </script>`
  const site = await serve((req, res) => {
    const url = req.url ?? ''
    if (url.startsWith('/redirect?')) {
      res.writeHead(302, { location: `${base}/${url.split('?')[1]}` }).end()
      return
    }
    const script = { '/worker.js': 'worker', '/shared.js': 'shared', '/sw.js': 'sw' }[url]
    if (script === undefined) html(res, page)
    else res.writeHead(200, { 'content-type': 'text/javascript' }).end(jobs(script))
  }, acceptWebSocket)

  const { tabs, evaluate } = await browser({ maxTabs: 20, ownPort: forbidden, ...setup })
  const main = await tabs.create()
  await tabs.navigate(main, `http://127.0.0.1:${site}/`, 'DOMContentLoaded', 10_000)
  await sleep(3_000)
  const pageWorked = await evaluate(main, 'window.socketOpen')
  await evaluate(main, `void window.open('${base}/popup')`)
  await evaluate(main, `void Object.assign(window.open('about:blank'), {}).location.assign('${base}/blank-popup')`)
  await Promise.all([
    `${base}/nav`, `http://127.0.0.1:${site}/redirect?nav-redirect`, `http://rebind.test:${forbidden}/nav-rebind`, `http://[::ffff:127.0.0.1]:${forbidden}/nav-mapped`,
  ].map(async (url) => {
    const tab = await tabs.create()
    await tabs.navigate(tab, url, 'commit', 5_000).catch(() => {})
  }))
  await evaluate(main, `void (location.href = '${base}/scripted')`)
  await sleep(1_000)
  return { hits, pageWorked }
}

describe.skipIf(executable === undefined)('requests of a page', { retry: 0, timeout: 60_000 }, () => {
  it('lets no request of any kind reach the harness port', async () => {
    const { hits, pageWorked } = await attack({})
    expect([...hits]).toEqual([])
    expect(pageWorked).toBe(true)
  })

  it('keeps a page of another site away from a local service the agent opened', async () => {
    const hits: string[] = []
    const service = await serve((req, res) => {
      hits.push(String(req.url))
      html(res, '<title>service</title>')
    }, (req, socket) => {
      hits.push(String(req.url))
      acceptWebSocket(req, socket)
    })
    const page = await serve((_req, res) => { html(res, '<title>page</title>') })
    const { tabs, policy, evaluate, go } = await browser()
    const tab = await tabs.create()
    await go(tab, `http://localhost:${service}/first`)
    policy.grantSession(`http://site.test:${page}`, true)
    await go(tab, `http://site.test:${page}/`)
    hits.length = 0
    const jobs = (from: string): string => `Promise.all(['localhost', '127.0.0.1'].flatMap((host, i) => {
      const at = host + ':${service}/${from}-' + i
      const quiet = document.createElement('iframe')
      Object.assign(quiet, { src: 'http://' + at + '-iframe', referrerPolicy: 'no-referrer' })
      document.body.append(quiet, Object.assign(new Image(), { src: 'http://' + at + '-image' }))
      return [
        fetch('http://' + at + '-post', { method: 'POST', mode: 'no-cors' }).catch(() => {}),
        fetch('http://' + at + '-get', { mode: 'no-cors', referrerPolicy: 'no-referrer' }).catch(() => {}),
        new Promise(done => { const socket = new WebSocket('ws://' + at + '-ws'); socket.onopen = socket.onerror = done }),
        new Promise(done => setTimeout(done, 1000)),
      ]
    })).then(() => 1)`
    expect(await evaluate(tab, jobs('site'))).toBe(1)
    expect(hits.filter(url => url !== '/favicon.ico')).toEqual([])

    // The agent and pages of this computer still reach it, except a request between two names that hides where it comes from.
    await go(tab, `http://localhost:${service}/again`)
    await go(tab, `http://localhost:${page}/`)
    expect(await evaluate(tab, jobs('local'))).toBe(1)
    const expected = ['/again', ...[0, 1].flatMap(i => [...i === 0 ? ['iframe', 'get'] : [], 'image', 'post', 'ws'].map(kind => `/local-${i}-${kind}`))]
    expect(hits.filter(url => url !== '/favicon.ico').sort()).toEqual(expected.sort())
  })

  it('would reach that port without the policy', async () => {
    const { hits } = await attack({ open: true })
    expect([...hits]).toEqual(expect.arrayContaining([
      'tcp', 'http /page-fetch-ip', 'http /page-fetch-rebind', 'ws /page-ws-name', 'http /worker-fetch-ip', 'ws /shared-ws-ip', 'ws /sw-ws-ip',
      'http /iframe', 'http /iframe-redirect', 'http /fetch-redirect', 'http /beacon', 'http /popup', 'http /blank-popup', 'http /nav',
      'http /nav-redirect', 'http /nav-rebind', 'http /nav-mapped', 'http /scripted',
    ]))
  })
})
