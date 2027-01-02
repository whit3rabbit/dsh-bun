/** Embedded documents in real Chromium: in the page's own process, in another one, and nested. */

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PageActions, type PageElement } from '../src/page.ts'
import type { Tab } from '../src/tabs.ts'
import { browser, executable, html, serve } from './installed-browser.ts'

const lines = (elements: readonly PageElement[]) =>
  elements.map(({ role, name, depth }) => `${'  '.repeat(depth)}${role} ${name}`.trimEnd())

const inner = (name: string, more = '') => `<title>${name} doc</title><style>body { margin: 0 }</style>
  <div style="height:60px"></div>
  <button onclick="document.title = 'pressed'; this.textContent = '${name} pressed'">${name} button</button>
  <form onsubmit="this.after('sent ' + new FormData(this).get('q')); return false"><input name="q" aria-label="${name} field"></form>
  <p>${name} text</p>${more}`

/** A page with a frame of the same site, and one of another site that holds a frame of a third. */
async function setup(frames: (port: number) => string, pages: Record<string, (port: number) => string> = {}) {
  const port = await serve((req, res) => {
    const path = req.url ?? '/'
    const own = pages[path]
    html(res, path === '/' ? `<title>Shop</title><style>body { margin: 0 } iframe { display: block; border: 7px solid red; margin: 11px }</style>${frames(port)}`
      : own?.(port) ?? inner(path.slice(1)))
  })
  const started = await browser({ open: true })
  const page = new PageActions(started.tabs)
  const tab = await started.tabs.create()
  await started.go(tab, `http://main.test:${port}/`)
  const refOf = async (name: string, at: Tab = tab) => {
    const [found] = await page.find(at, { query: name, by: 'text', limit: 1 })
    if (found?.ref === undefined) throw new Error(`${name} was not found`)
    return found.ref
  }
  const click = async (name: string) => { await page.point(tab, { action: 'click', target: { ref: await refOf(name) } }) }
  return { ...started, page, tab, port, refOf, click }
}

const NESTED = {
  '/Outer': (port: number) => inner('Outer', `<iframe title="Third" src="http://third.test:${port}/Third" width="300" height="160"></iframe>`),
}
const THREE = (port: number) => `<h1>Top</h1><iframe title="Same" src="/Same" width="400" height="160"></iframe>
  <iframe title="Other" src="http://other.test:${port}/Outer" width="500" height="400"></iframe><p>Bottom</p>`

describe.skipIf(executable === undefined)('frames', () => {
  it('appear where the page embeds them, in the list, in searches, and in the text', async () => {
    const { page, tab, port } = await setup(THREE, NESTED)
    expect(lines(await page.read(tab, { filter: 'interactive', depth: 15 }))).toEqual([
      'frame Same', '  button Same button', '  textbox Same field',
      'frame Other', '  button Outer button', '  textbox Outer field', '  frame Third', '    button Third button', '    textbox Third field',
    ])
    const all = lines(await page.read(tab, { filter: 'all', depth: 15 })).map(line => line.trim())
    expect(all.indexOf('heading Top')).toBeLessThan(all.indexOf('frame Same'))
    expect(all.indexOf('StaticText Third text')).toBeLessThan(all.indexOf('StaticText Bottom'))
    expect(lines(await page.read(tab, { filter: 'interactive', depth: 0 }))).toEqual([])

    const byCss = await page.find(tab, { query: 'button', by: 'css', limit: 10 })
    expect(byCss.map(({ name, frame }) => [name, frame])).toEqual([
      ['Same button', `http://main.test:${port}/Same`], ['Outer button', `http://other.test:${port}/Outer`], ['Third button', `http://third.test:${port}/Third`],
    ])
    expect(await page.find(tab, { query: 'button', by: 'css', limit: 2 })).toHaveLength(2)
    const [third] = await page.find(tab, { query: 'Third button', by: 'text', limit: 5 })
    expect(third).toMatchObject({ ref: byCss[2]?.ref, frame: `http://third.test:${port}/Third` })

    const text = await page.text(tab)
    expect(text.indexOf('Bottom')).toBeLessThan(text.indexOf(`frame "Same" http://main.test:${port}/Same\n`))
    expect(text).toContain(`frame "Third" http://third.test:${port}/Third\nThird button`)

    const [frame] = await page.find(tab, { query: 'frame', by: 'role', limit: 1 })
    expect(lines(await page.read(tab, { filter: 'interactive', depth: 15, ref: frame?.ref }))).toEqual(['frame Same', '  button Same button', '  textbox Same field'])
  }, 40_000)

  it('take clicks, text, and values', async () => {
    const { page, tab, click, refOf } = await setup(THREE, NESTED)
    for (const name of ['Same', 'Outer', 'Third']) {
      await click(`${name} button`)
      await page.fill(tab, await refOf(`${name} field`), `to ${name}`, true)
      await click(`${name} field`)
      await page.key(tab, 'End')
      await page.type(tab, ' typed')
      const text = await page.text(tab)
      expect(text).toContain(`${name} pressed`)
      expect(text).toContain(`sent to ${name}`)
      const [field] = await page.find(tab, { query: `${name} field`, by: 'text', limit: 1 })
      expect(field?.state).toContain(`value="to ${name} typed"`)
    }
  }, 40_000)

  it('are found when they are scrolled, scaled, turned, or far down the page', async () => {
    const tall = (name: string) => `<body style="margin:0"><div style="height:2000px"></div>${inner(name)}<div style="height:2000px"></div>`
    const { click, page, tab } = await setup(port => `<div style="height:3000px"></div>
      <iframe title="A" src="/Tall" width="300" height="100"></iframe>
      <iframe title="B" src="http://other.test:${port}/Far" width="300" height="100" style="transform: scale(0.5) rotate(20deg); padding: 13px"></iframe>
      <iframe title="C" src="http://other.test:${port}/Long" width="300" height="5000"></iframe><div style="height:3000px"></div>`,
    { '/Tall': () => tall('Tall'), '/Far': () => tall('Far'), '/Long': () => tall('Long') })
    for (const name of ['Tall', 'Far', 'Long', 'Tall']) await click(name === 'Tall' ? 'Tall ' : `${name} button`)
    const text = await page.text(tab)
    for (const name of ['Tall', 'Far', 'Long']) expect(text).toContain(`${name} pressed`)
  }, 40_000)

  it('are not pressed through something that covers them, from inside or outside', async () => {
    const { page, tab, refOf, evaluate } = await setup(port => `<iframe title="Other" src="http://other.test:${port}/Outer" width="500" height="400"></iframe>
      <div id="banner" style="position:fixed;inset:0;background:white">Accept cookies</div>`, {
      '/Outer': () => inner('Outer', '<div id="veil" style="position:fixed;inset:0;background:white">Sign in first</div>'),
    })
    const target = { ref: await refOf('Outer button') }
    const press = () => page.point(tab, { action: 'click', target })
    await expect(press()).rejects.toMatchObject({ code: 'ELEMENT_COVERED', message: expect.stringContaining('Accept cookies') as string })
    await evaluate(tab, 'document.querySelector("#banner").remove()')
    await expect(press()).rejects.toMatchObject({ code: 'ELEMENT_COVERED', message: expect.stringContaining('Sign in first') as string })
    expect(await page.text(tab)).not.toContain('Outer pressed')
  }, 40_000)

  it('give up the element under a point, and the focused one', async () => {
    const { page, tab, tabs, evaluate, refOf } = await setup(port => `<button id="pay"><span>Pay <b>now</b></span></button><div id="host"></div>
      <ul><li>One</li><li>Two</li></ul><iframe title="Other" src="http://other.test:${port}/Outer" width="500" height="400"></iframe>
      <script>host.attachShadow({ mode: 'open' }).innerHTML = '<button>Shadow</button>'; window.seen = []
      for (const type of ['mousemove', 'mousedown', 'focusin']) addEventListener(type, event => seen.push(type), true)</script>`, NESTED)
    const middle = async (script: string) => {
      const [x, y] = await evaluate(tab, `(() => { const box = (${script}).getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2] })()`) as [number, number]
      return { x, y }
    }
    const pay = await page.elementAt(tab, await middle('document.querySelector("b")'))
    expect(pay).toMatchObject({ role: 'button', name: 'Pay now', tag: 'button', selector: '#pay', ref: await refOf('Pay now') })
    expect(pay?.box.width).toBeGreaterThan(20)
    expect(await page.elementAt(tab, await middle('host.shadowRoot.firstChild'))).toMatchObject({ name: 'Shadow', tag: 'button', selector: 'button' })
    expect(await page.elementAt(tab, await middle('document.querySelectorAll("li")[1]'))).toMatchObject({ tag: 'li', selector: 'li:nth-of-type(2)' })

    const frame = await evaluate(tab, '(() => { const { x, y } = document.querySelector("iframe").getBoundingClientRect(); return [x + 7, y + 7] })()') as [number, number]
    const inFrame = await page.elementAt(tab, { x: frame[0] + 10, y: frame[1] + 68 })
    expect(inFrame).toMatchObject({ name: 'Outer button', tag: 'button', frame: expect.stringContaining('other.test') as string, ref: await refOf('Outer button') })
    expect(inFrame?.box).toMatchObject({ x: frame[0], y: frame[1] + 60 })

    expect(await page.elementAt(tab, null)).toBeUndefined()
    expect(await evaluate(tab, 'seen.join()')).toBe('')
    for (const name of ['Pay now', 'Shadow', 'Outer button']) {
      await page.key(tab, 'Tab')
      expect((await page.elementAt(tab, null))?.name).toBe(name)
    }
    await tabs.close(tab.id)
  }, 40_000)

  it('end their refs when they open another document, and only theirs', async () => {
    const { page, tab, refOf, evaluate } = await setup(THREE, NESTED)
    const refs = { same: await refOf('Same button'), outer: await refOf('Outer button') }
    await evaluate(tab, 'new Promise(done => { const frame = document.querySelector("iframe"); frame.onload = done; frame.src = "/Next" })')
    await expect(page.point(tab, { action: 'click', target: { ref: refs.same } })).rejects.toMatchObject({ code: 'REF_STALE' })
    await page.point(tab, { action: 'click', target: { ref: refs.outer } })
    expect(await refOf('Next button')).not.toBe(refs.same)
    await evaluate(tab, 'document.querySelectorAll("iframe")[1].remove()')
    await expect(page.fill(tab, refs.outer, 'x', false)).rejects.toMatchObject({ code: 'REF_STALE' })
    expect(lines(await page.read(tab, { filter: 'interactive', depth: 15 }))).toEqual(['frame Same', '  button Next button', '  textbox Next field'])
  }, 40_000)

  it('count for a wait', async () => {
    const { page, tab } = await setup(port => `<iframe src="http://other.test:${port}/Late" width="300" height="200"></iframe>`, {
      '/Late': () => '<p id="old">Loading</p><script>setTimeout(() => { old.remove(); document.body.append("Ready now") }, 900)</script>',
    })
    await page.waitFor(tab, { query: 'loading', by: 'text', state: 'visible', timeoutMs: 5_000 })
    await page.waitFor(tab, { query: '#old', by: 'css', state: 'gone', timeoutMs: 5_000 })
    await page.waitFor(tab, { query: 'ready now', by: 'text', state: 'visible', timeoutMs: 5_000 })
    await expect(page.waitFor(tab, { query: 'never', by: 'text', state: 'visible', timeoutMs: 300 })).rejects.toMatchObject({ code: 'WAIT_TIMED_OUT' })
  }, 40_000)

  it('are left out when nobody sees them, when they are stuck, or when the user blocked their site', async () => {
    const { page, tab, tabs } = await setup(port => `<iframe src="/Gone" style="display:none"></iframe><iframe src="/Hidden" style="visibility:hidden"></iframe>
      <iframe src="/Pixel" width="1" height="1"></iframe><iframe src="http://other.test:${port}/Blocked" width="200" height="200"></iframe>
      <iframe src="http://third.test:${port}/Stuck" width="200" height="200"></iframe><iframe src="/Good" width="200" height="200"></iframe>`, {
      '/Stuck': () => `${inner('Stuck')}<script>onmessage = () => { for (;;) {} }; onload = () => setTimeout(() => { for (;;) {} }, 300)</script>`,
    })
    vi.spyOn(tabs, 'refusesSite').mockImplementation(address => address.includes('other.test'))
    await new Promise((resolve) => { setTimeout(resolve, 500) })
    const text = await page.text(tab)
    expect(text).toContain('Good text')
    for (const name of ['Gone', 'Hidden', 'Pixel', 'Blocked', 'Stuck']) expect(text).not.toContain(`${name} text`)
    const names = lines(await page.read(tab, { filter: 'interactive', depth: 15 }))
    expect(names).toEqual(['frame Good doc', '  button Good button', '  textbox Good field'])
  }, 40_000)

  it('get a file only when the user allowed their site', async () => {
    const files = '<input type="file" aria-label="Papers" onchange="document.body.append(\'got \' + this.files[0].name)">'
    const { page, tab, tabs, refOf, root } = await setup(port => `<iframe src="http://other.test:${port}/Files" width="300" height="200"></iframe>`, { '/Files': () => files })
    const path = join(root, 'note.txt')
    await writeFile(path, 'x')
    const ref = await refOf('Papers')
    const refusal = vi.spyOn(tabs, 'assertSiteAllowed').mockImplementation((_tab, address) => { throw new Error(`asked for ${new URL(address).hostname}`) })
    await expect(page.chooseFiles(tab, ref, [path])).rejects.toThrow('asked for other.test')
    expect(await page.text(tab)).not.toContain('got')
    refusal.mockRestore()
    await page.chooseFiles(tab, ref, [path])
    expect(await page.text(tab)).toContain('got note.txt')
  }, 40_000)
})
