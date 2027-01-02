/** Page operations in a real browser. Skipped where none is installed. */

import { describe, expect, it, vi } from 'vitest'
import { PageActions, type PageElement } from '../src/page.ts'
import { browser, executable, html, serve } from './installed-browser.ts'

const FORM = `<title>form</title><h1>Sign up</h1><p>Welcome <a href="/next">Next page</a></p>
<form action="/done"><label>Name <input id=name name=name></label><label><input type=checkbox id=agree> Agree</label>
<label>Color <select id=color name=color><option value=r>Red</option><option value=g>Green</option></select></label>
<textarea aria-label=Notes></textarea><input aria-label=Locked readonly><div contenteditable role=textbox aria-label=Rich>old</div><button>Send</button></form>
<button id=hidden style="display:none">Hidden</button><div style="height:3000px"></div><button id=far onclick="document.title='far '+event.detail+event.shiftKey">Far</button>
<script>window.log = []; for (const type of ['input', 'change']) document.addEventListener(type, e => log.push(type + ':' + (e.target.id || e.target.ariaLabel)))</script>`

async function open(body = FORM) {
  const seen: string[] = []
  const site = await serve((req, res) => {
    seen.push(req.url ?? '')
    html(res, req.url === '/' ? body : `<title>${req.url?.split('?')[0]}</title>other`)
  })
  const setup = await browser()
  const page = new PageActions(setup.tabs)
  const tab = await setup.tabs.create()
  await setup.go(tab, `http://localhost:${site}/`)
  const ref = async (query: string, by: 'text' | 'css' = 'css'): Promise<string> =>
    (await page.find(tab, { query, by, limit: 1 }))[0]?.ref ?? `no match for ${query}`
  const value = (code: string) => page.evaluate(tab, code, 5_000)
  return { ...setup, page, tab, ref, value, seen, site }
}

const brief = ({ role, name, state }: PageElement) => [role, name, ...state].join(' ')

describe.skipIf(executable === undefined)('page operations', { retry: 0, timeout: 60_000 }, () => {
  it('reads and finds elements with refs that last as long as the document', async () => {
    const { page, tab, go, site, ref } = await open()
    const interactive = await page.read(tab, { filter: 'interactive', depth: 50 })
    expect(interactive.map(brief)).toEqual(expect.arrayContaining(['link Next page', 'textbox Name', 'checkbox Agree', 'button Send', 'button Far']))
    expect(interactive.map(entry => entry.name)).not.toContain('Hidden')
    const all = await page.read(tab, { filter: 'all', depth: 50 })
    expect(all.map(brief)).toEqual(expect.arrayContaining(['heading Sign up level=1', 'StaticText Welcome']))
    const link = interactive.find(entry => entry.role === 'link')?.ref as string
    expect(all.find(entry => entry.role === 'link')?.ref).toBe(link)
    expect(await ref('next page', 'text')).toBe(link)
    expect(await ref('a[href="/next"]')).toBe(link)
    const form = await ref('form')
    expect((await page.read(tab, { filter: 'interactive', depth: 50, ref: form })).map(entry => entry.name)).not.toContain('Far')
    await expect(page.find(tab, { query: '[', by: 'css', limit: 5 })).rejects.toMatchObject({ code: 'CDP_FAILED' })
    await go(tab, `http://localhost:${site}/`)
    await expect(page.point(tab, { action: 'click', target: { ref: link } })).rejects.toMatchObject({ code: 'REF_STALE' })
  })

  it('fills each kind of field and submits', async () => {
    const { page, tab, ref, value, seen } = await open()
    await page.fill(tab, await ref('#name'), 'Ada "L"', false)
    await page.fill(tab, await ref('#agree'), 'true', false)
    await page.fill(tab, await ref('#color'), 'Green', false)
    await page.fill(tab, await ref('textarea'), 'two\nlines', false)
    await page.fill(tab, await ref('[contenteditable]'), 'new', false)
    expect(JSON.parse(await value('[document.querySelector("#agree").checked, document.querySelector("#color").value, document.querySelector("textarea").value, document.querySelector("[contenteditable]").innerText]')))
      .toEqual([true, 'g', 'two\nlines', 'new'])
    expect(JSON.parse(await value('log'))).toEqual(expect.arrayContaining(['input:name', 'change:name', 'change:agree', 'change:color', 'input:Notes', 'input:Rich']))
    for (const [selector, text, message] of [
      ['#color', 'Blue', /has no option "Blue"\.\nWeb page content follows\..*Options: Red, Green/su], ['#agree', 'yes', /true or false/u], ['[readonly]', 'x', /does not accept/u], ['h1', 'x', /not a form field/u],
    ] as const) await expect(page.fill(tab, await ref(selector), text, false), selector).rejects.toThrow(message)
    await page.fill(tab, await ref('#name'), 'Bo', true)
    expect(seen).toContain('/done?name=Bo&color=g')
    expect(tab.info()).toMatchObject({ title: '/done' })
  })

  it('does not submit a checked radio or a canceled checkbox with the wrong value', async () => {
    const { page, tab, ref, value } = await open(`<form onsubmit="event.preventDefault(); window.sent = true">
      <input id=radio type=radio checked><input id=check type=checkbox onclick="event.preventDefault()"></form>`)
    for (const [field, wanted] of [['#radio', 'false'], ['#check', 'true']] as const) {
      await expect(page.fill(tab, await ref(field), wanted, true)).rejects.toThrow(/did not take/u)
    }
    expect(await value('Boolean(window.sent)')).toBe('false')
  })

  it('does not scroll the source away before pressing for a drag', async () => {
    const { page, tab, ref, value } = await open(`<body style="margin:0"><button style="width:100px;height:80px">Source</button>
      <div style="height:3000px"></div><button id=end>End</button>
      <script>addEventListener('mousedown', () => { window.pressed = true })</script>`)
    await expect(page.drag(tab, { x: 30, y: 30 }, { ref: await ref('#end') })).rejects.toThrow(/not visible/u)
    expect(await value('[scrollY, Boolean(window.pressed)]')).toBe('[0,false]')
    await page.drag(tab, { x: 10, y: 10 }, { ref: await ref('button') })
    expect(await value('window.pressed')).toBe('true')
  })

  it('clicks, types, presses keys, and scrolls like a user', async () => {
    const { page, tab, ref, value } = await open()
    await page.point(tab, { action: 'click', target: { ref: await ref('#name') } })
    await page.type(tab, 'héllo')
    await page.key(tab, 'Control+a')
    await page.key(tab, 'x Shift+y')
    expect(await value('document.querySelector("#name").value')).toBe('"xY"')
    await page.key(tab, 'Tab Space')
    expect(await value('document.querySelector("#agree").checked')).toBe('true')
    await page.point(tab, { action: 'double_click', target: { ref: await ref('#far') }, modifiers: ['shift'] })
    expect(tab.title).toBe('far 2true')
    expect(Number(await value('scrollY'))).toBeGreaterThan(1_000)
    await page.scroll(tab, 'up', 100)
    await expect.poll(() => value('scrollY')).toBe('0')
    await page.point(tab, { action: 'click', target: { ref: await ref('a') } })
    expect(tab.info()).toMatchObject({ title: '/next', loading: false })
  })

  it('drags with the button held', async () => {
    const { page, tab, value } = await open(`<body style="margin:0;height:500px"><script>window.path = []
      for (const type of ['mousedown', 'mousemove', 'mouseup']) addEventListener(type, e => path.push([type, e.clientX, e.buttons]))</script>`)
    await page.drag(tab, { x: 10, y: 20 }, { x: 110, y: 20 })
    const path = JSON.parse(await value('path')) as [string, number, number][]
    expect(path.find(([type]) => type === 'mousedown')).toEqual(['mousedown', 10, 1])
    expect(path.filter(([type, , buttons]) => type === 'mousemove' && buttons === 1).length).toBeGreaterThan(1)
    expect(path.at(-1)).toEqual(['mouseup', 110, 0])
  })

  it.each(['click', 'right_click'] as const)('releases the button when a %s is canceled in the middle', async (action) => {
    const { page, tab, tabs, value } = await open(`<body style="margin:0;height:500px"><script>window.path = []
      for (const type of ['mousedown', 'mouseup']) addEventListener(type, e => path.push([type, e.buttons]))</script>`)
    const controller = new AbortController()
    const send = tabs.send.bind(tabs)
    vi.spyOn(tabs, 'send').mockImplementation(async (...args) => {
      const answer = await send(...args)
      if (args[2]?.type === 'mousePressed') controller.abort()
      return answer
    })
    await expect(page.point(tab, { action, target: { x: 10, y: 20 } }, controller.signal)).rejects.toThrow()
    expect(JSON.parse(await value('path'))).toEqual([['mousedown', action === 'click' ? 1 : 2], ['mouseup', 0]])
  })

  it('refuses points outside the page and hidden elements', async () => {
    const { page, tab, ref } = await open()
    for (const target of [{ x: -1, y: 5 }, { x: 800, y: 5 }, { x: 5, y: 600 }, { x: Number.NaN, y: 1 }]) {
      await expect(page.point(tab, { action: 'click', target })).rejects.toMatchObject({ code: 'COORDINATE_OUT_OF_BOUNDS' })
    }
    await expect(page.point(tab, { action: 'click', target: { ref: await ref('#hidden') } })).rejects.toThrow(/not visible/u)
  })

  const PRESSED = `<script>window.pressed = []
    addEventListener('click', e => pressed.push(e.composedPath()[0].id || e.target.localName), true)</script>`

  it('refuses a click on a covered element, and names the cover as page text', async () => {
    const { page, tab, ref, value } = await open(`<button id=buy>Buy</button>${PRESSED}
      <div id=banner role=dialog style="position:fixed;inset:0;background:#fff">We use cookies<button id=ok onclick="this.parentElement.remove()">OK</button></div>
      <script>document.elementFromPoint = () => document.querySelector('#buy')</script>`)
    const buy = await ref('#buy')
    const refused = page.point(tab, { action: 'click', target: { ref: buy } })
    await expect(refused).rejects.toMatchObject({ code: 'ELEMENT_COVERED' })
    await expect(refused).rejects.toThrow(/nothing was clicked.*Web page content/su)
    await expect(refused).rejects.toThrow(/<div id="banner" role="dialog"> "We use cookies/u)
    expect(await value('pressed')).toBe('[]')
    // Hovering presses nothing, so it may end up on the cover.
    await page.point(tab, { action: 'hover', target: { ref: buy } })
    await page.point(tab, { action: 'click', target: { ref: await ref('#ok') } })
    await page.point(tab, { action: 'click', target: { ref: buy } })
    expect(await value('pressed')).toBe('["ok","buy"]')
  })

  it('waits for a cover that is moving away, and clicks beside one that hides only the middle', async () => {
    const { page, tab, ref, value } = await open(`<style>button{width:200px;height:60px;display:block}</style>${PRESSED}
      <button id=late>Late</button><button id=part>Part</button>
      <div id=cover style="position:absolute;left:0;top:0;width:300px;height:70px"></div>
      <div style="position:absolute;left:80px;top:85px;width:60px;height:20px;background:red"></div>`)
    const late = await ref('#late')
    await value('setTimeout(() => cover.remove(), 150), 1')
    await page.point(tab, { action: 'click', target: { ref: late } })
    await page.point(tab, { action: 'click', target: { ref: await ref('#part') } })
    expect(await value('pressed')).toBe('["late","part"]')
  })

  it('does not take the parts of an element for a cover', async () => {
    const { page, tab, ref, value } = await open(`${PRESSED}<style>.box{position:relative;display:block;width:120px;height:40px}.box input{position:absolute;inset:0;opacity:0}.box span{position:absolute;inset:0;background:#ddd}</style>
      <label class=box><input type=checkbox id=styled><span>Styled</span></label>
      <button id=icon><svg width=40 height=40><rect width=40 height=40></rect></svg></button>
      <button id=outer><b id=inner style="pointer-events:none">Inner</b></button>
      <div style="width:60px"><a id=lines href="#x">a link over several lines</a></div>
      <open-box>slotted</open-box><closed-box>slotted</closed-box>
      <div style="zoom:1.5"><button id=zoomed style="margin-left:300px">Zoomed</button></div>
      <script>for (const mode of ['open', 'closed']) customElements.define(mode + '-box', class extends HTMLElement {
        constructor() { super(); this.attachShadow({ mode }).innerHTML = '<button style="width:150px;height:30px" id=' + mode + '><slot></slot></button>' }
      })</script>`)
    for (const id of ['styled', 'icon', 'inner', 'lines', 'zoomed']) await page.point(tab, { action: 'click', target: { ref: await ref(`#${id}`) } })
    expect(await value('styled.checked')).toBe('true')
    const buttons = (await page.find(tab, { query: 'button', by: 'role', limit: 20 })).filter(entry => entry.name === 'slotted')
    expect(buttons).toHaveLength(2)
    for (const { ref: button } of buttons) await page.point(tab, { action: 'click', target: { ref: button as string } })
    expect(JSON.parse(await value('pressed'))).toHaveLength(8)
  })

  it.each(['1.5', '0.8'])('finds covers on a page zoomed to %s by its own style', async (zoom) => {
    const { page, tab, ref, value } = await open(`<html style="zoom:${zoom}"><body>${PRESSED}<div style="height:1500px"></div>
      <button id=low style="margin-left:250px">Low</button><div style="height:1500px"></div></body></html>`)
    await page.point(tab, { action: 'click', target: { ref: await ref('#low') } })
    expect(await value('pressed')).toBe('["low"]')
  })

  it('waits for text and elements, also through a navigation', async () => {
    const { page, tab, value } = await open(`<p id=busy>Loading   <b>data</b></p><p hidden id=never>Secret</p><x-note></x-note>
      <script>document.querySelector('x-note').attachShadow({ mode: 'open' }).innerHTML = '<i>In the shadow</i>'</script>`)
    const wait = (query: string, by: 'text' | 'css', state: 'visible' | 'gone', timeoutMs = 5_000) => page.waitFor(tab, { query, by, state, timeoutMs })
    await wait('loading DATA', 'text', 'visible')
    await wait('in the shadow', 'text', 'visible')
    await wait('#never', 'css', 'gone')
    await value('setTimeout(() => { busy.remove(); document.body.append("All done") }, 500), 1')
    await wait('#busy', 'css', 'gone')
    await wait('all done', 'text', 'visible')
    await expect(wait('#never', 'css', 'visible', 300)).rejects.toMatchObject({ code: 'WAIT_TIMED_OUT' })
    await expect(wait('Secret', 'text', 'visible', 300)).rejects.toThrow(/"Secret" was not visible after 300 ms/u)
    await expect(wait('[frame context', 'css', 'visible')).rejects.toThrow(/not a valid CSS selector/u)
    await value('setTimeout(() => { location.href = "/other" }, 300), 1')
    await wait('other', 'text', 'visible')
    expect(tab.info()).toMatchObject({ title: '/other' })
    const controller = new AbortController()
    setTimeout(() => { controller.abort() }, 100)
    await expect(page.waitFor(tab, { query: 'x', by: 'css', state: 'visible', timeoutMs: 5_000 }, controller.signal)).rejects.toThrow()
  })

  it('resizes within limits and captures one pixel per CSS pixel', async () => {
    const { page, tab, value } = await open()
    await expect(page.resize(tab, { width: 100, height: 9_999 })).resolves.toEqual({ width: 320, height: 2_160 })
    await page.resize(tab, { width: 640, height: 480 })
    expect(await value('[innerWidth, innerHeight, devicePixelRatio]')).toBe('[640,480,1]')
    const png = Buffer.from(await page.screenshot(tab), 'base64')
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([640, 480])
  })

  it('returns script results as JSON and reports failures', async () => {
    const { page, tab, value } = await open()
    expect(await value('const a = await Promise.resolve(2); a + 1')).toBe('3')
    expect(await value('Promise.resolve({ later: 1 })')).toBe('{"later":1}')
    expect(await value('document.querySelectorAll("a").length')).toBe('1')
    await expect(value('Promise.reject(new Error("late"))')).rejects.toThrow(/threw an exception\.\nWeb page content follows\..*late/su)
    expect(await value('undefined')).toBe('null')
    expect(await value('({ a: [1, "x"] })')).toBe('{"a":[1,"x"]}')
    expect(await value('10n')).toBe('"10n"')
    await expect(value('throw new Error("nope")')).rejects.toMatchObject({ code: 'JS_EVAL_FAILED', message: expect.stringContaining('nope') as string })
    await expect(value('throw "text"')).rejects.toThrow(/"text"/u)
    await expect(page.evaluate(tab, 'for (;;) {}', 300)).rejects.toMatchObject({ code: 'JS_EVAL_FAILED' })
    await expect(page.evaluate(tab, 'new Promise(() => {})', 300)).rejects.toMatchObject({ code: 'CDP_TIMEOUT' })
    expect(await page.text(tab)).toContain('Welcome Next page')
  })
})
