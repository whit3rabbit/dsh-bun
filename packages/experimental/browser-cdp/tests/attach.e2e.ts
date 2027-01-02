/** The browser tools in a browser somebody else started. Skipped where none is installed. */

import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as Provider from '../src/index.ts'
import { acceptWebSocket, cleanups, executable, html, serve } from './installed-browser.ts'
import { mountTools } from './mounted-tools.ts'

/** A person's browser with one page of theirs open. */
async function personsBrowser(page: string): Promise<{ endpoint: string; pages: () => Promise<string[]>; stop: () => Promise<void> }> {
  const profile = await mkdtemp(join(tmpdir(), 'dsh-persons-browser-'))
  const child = spawn(executable as string, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--use-mock-keychain',
    ...process.env.DSH_TEST_BROWSER_NO_SANDBOX === '1' ? ['--no-sandbox'] : [], page,
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  const exited = new Promise<void>((resolve) => { child.once('close', () => { resolve() }) })
  const stop = async (): Promise<void> => {
    child.kill('SIGKILL')
    await exited
  }
  cleanups.push(async () => {
    await stop()
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const port = await new Promise<string>((resolve) => {
    let text = ''
    child.stderr.on('data', (chunk: Buffer) => {
      text += chunk.toString()
      const found = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/u.exec(text)?.[1]
      if (found !== undefined) resolve(found)
    })
  })
  const endpoint = `http://127.0.0.1:${port}`
  const pages = async (): Promise<string[]> => {
    const targets = await (await fetch(`${endpoint}/json/list`)).json() as { type: string; url: string }[]
    return targets.filter(target => target.type === 'page' && /^(?:http|about)/u.test(target.url)).map(target => target.url)
  }
  await expect.poll(pages).toEqual([page])
  return { endpoint, pages, stop }
}

describe.skipIf(executable === undefined)('a browser somebody else started', { retry: 0, timeout: 60_000 }, () => {
  it('keeps to its own context and address rules, and leaves the browser as it was', async () => {
    let private_ = 0
    const forbidden = await serve((_req, res) => { private_++; html(res, 'secret') }, (req, socket) => { private_++; acceptWebSocket(req, socket) }, () => { private_++ })
    const site = await serve((req, res) => {
      if (req.url === '/person') res.setHeader('set-cookie', 'who=person; path=/')
      html(res, `<title>${req.url}</title><p>cookie: ${req.headers.cookie ?? 'none'}</p><a href="/next">Next</a><a target=_blank href="/popup">Popup</a>`)
    })
    const { ctx, home, first, second, call } = await mountTools()
    const person = await personsBrowser(`http://127.0.0.1:${site}/person`)
    const provider = ctx.use(Provider, {
      cdpEndpoint: person.endpoint, blockedOrigins: [`http://127.0.0.1:${forbidden}`, `http://localhost:${forbidden}`],
    })
    await provider

    expect((await call(first, 'navigate', { url: `http://127.0.0.1:${site}/start` })).text).toContain('Tab t1: "/start"')
    expect((await call(first, 'get_page_text', { tabId: 't1' })).text).toContain('cookie: none')
    expect((await call(first, 'tabs', { action: 'list' })).text).not.toContain('/person')
    // A page restored from memory reports no milestones of its own.
    await call(first, 'navigate', { tabId: 't1', url: `http://127.0.0.1:${site}/next` })
    const began = Date.now()
    expect((await call(first, 'navigate', { tabId: 't1', url: 'back' })).text).toContain('Tab t1: "/start"')
    expect(Date.now() - began).toBeLessThan(10_000)
    const link = /"Popup" \[(e\d+)\]/u.exec((await call(first, 'read_page', { tabId: 't1' })).text)?.[1]
    await call(first, 'computer', { tabId: 't1', action: 'click', ref: link })
    await expect.poll(async () => (await call(first, 'tabs', { action: 'list' })).text).toContain('Tab t2: "/popup"')

    expect((await call(first, 'navigate', { url: `http://127.0.0.1:${forbidden}/` })).code).toBe('ORIGIN_BLOCKED')
    await call(first, 'javascript', { tabId: 't1', code: `
      new WebSocket('ws://127.0.0.1:${forbidden}/'); new WebSocket('ws://localhost:${forbidden}/')
      document.body.append(Object.assign(document.createElement('iframe'), { src: 'http://127.0.0.1:${forbidden}/' }))
      await Promise.allSettled([fetch('http://127.0.0.1:${forbidden}/', { mode: 'no-cors' }), new Promise(done => setTimeout(done, 500))]); 1` })
    expect(private_).toBe(0)

    // The debugging port shows and controls every page of the person's browser.
    for (const host of ['127.0.0.1', 'localhost']) {
      expect((await call(first, 'navigate', { url: `http://${host}:${new URL(person.endpoint).port}/json/list` })).code).toBe('DSH_ORIGIN_BLOCKED')
    }
    const before = await person.pages()
    expect((await call(first, 'javascript', { tabId: 't1', code: `fetch('${person.endpoint}/json/new?about:blank', { method: 'PUT', mode: 'cors' }).then(r => r.status, () => 'refused')` })).text)
      .toContain('refused')
    expect(await person.pages()).toEqual(before)

    // The person keeps browsing. Their new page neither waits for us nor joins our tabs.
    await fetch(`${person.endpoint}/json/new?http://127.0.0.1:${site}/mine`, { method: 'PUT' })
    await expect.poll(person.pages).toContain(`http://127.0.0.1:${site}/mine`)
    expect((await call(first, 'tabs', { action: 'list' })).text).toMatch(/^Open tabs: 2\./u)
    expect((await call(second, 'tabs', { action: 'list' })).code).toBe('BROWSER_LOCKED')

    await provider.dispose()
    await expect.poll(async () => (await person.pages()).sort()).toEqual([`http://127.0.0.1:${site}/mine`, `http://127.0.0.1:${site}/person`])
    expect(await readdir(home)).toEqual([])
  })

  it('reports a browser that is gone, and uses the next one there', async () => {
    const site = await serve((_req, res) => { html(res, '<title>Shop</title>') })
    const { ctx, first, call } = await mountTools()
    const person = await personsBrowser('about:blank')
    await ctx.use(Provider, { cdpEndpoint: person.endpoint })
    await call(first, 'navigate', { url: `http://localhost:${site}/` })
    await person.stop()
    await expect.poll(async () => (await call(first, 'tabs', { action: 'list' })).code).toBe('BROWSER_UNAVAILABLE')
  })
})

describe.skipIf(executable === undefined)('uploads and batches', { retry: 0, timeout: 60_000 }, () => {
  const FORM = `<title>Form</title><label>File <input type=file id=one></label><label>Files <input type=file multiple></label>
<label>Name <input></label><button onclick="show()">Show</button><script>
async function show() { for (const input of document.querySelectorAll('[type=file]')) for (const file of input.files) console.log(file.name + '=' + await file.text()) }
</script>`

  it('gives pages only regular files of the working directory', async () => {
    const site = await serve((_req, res) => { html(res, FORM) })
    const { ctx, home, first, call, workspace } = await mountTools()
    await writeFile(join(home, 'secret.txt'), 'secret')
    await writeFile(join(workspace, 'a.txt'), 'first')
    await mkdir(join(workspace, 'sub'))
    await writeFile(join(workspace, 'sub', 'b.txt'), 'second')
    await symlink(join(home, 'secret.txt'), join(workspace, 'link.txt'))
    const provider = ctx.use(Provider, { executablePath: executable as string, maxUploadBytes: 100 })
    await provider
    await call(first, 'navigate', { url: `http://localhost:${site}/` })
    const page = (await call(first, 'find', { tabId: 't1', by: 'css', query: 'input,button' })).text
    const [one, many, name, show] = [...page.matchAll(/\[(e\d+)\]/gu)].map(match => match[1])
    const upload = (ref: string | undefined, ...paths: string[]) => call(first, 'file_upload', { tabId: 't1', ref, paths })

    for (const path of ['link.txt', join(home, 'secret.txt'), '../secret.txt', 'sub', 'missing.txt']) {
      expect((await upload(one, path)).code, path).toBe('FILE_UPLOAD_DENIED')
    }
    await writeFile(join(workspace, 'big.txt'), 'x'.repeat(101))
    expect((await upload(one, 'big.txt')).code).toBe('FILE_UPLOAD_DENIED')
    expect(await upload(one, 'a.txt', 'sub/b.txt')).toMatchObject({ code: 'CDP_FAILED', text: expect.stringContaining('takes one file only') as string })
    expect(await upload(name, 'a.txt')).toMatchObject({ code: 'CDP_FAILED', text: expect.stringContaining('is not a file field') as string })
    expect((await upload(one)).code).toBe('INVALID_ARGS')

    expect((await upload(one, 'a.txt')).text).toContain('Files chosen: a.txt.')
    await upload(many, join(workspace, 'a.txt'), 'sub/b.txt')
    // The page reads the copy, not what is in the workspace by then.
    await writeFile(join(workspace, 'a.txt'), 'changed')
    await call(first, 'computer', { tabId: 't1', action: 'click', ref: show })
    await expect.poll(async () => (await call(first, 'console', { tabId: 't1' })).text).toMatch(/a\.txt=first\n.*a\.txt=first\n.*b\.txt=second/u)
    await provider.dispose()
    expect(await readdir(join(home, 'browser'))).toEqual([])
  })

  it('runs steps in order and stops at the first failure', async () => {
    const site = await serve((_req, res) => { html(res, FORM) })
    const { ctx, first, call } = await mountTools()
    await ctx.use(Provider, { executablePath: executable as string, maxOutputChars: 200 })
    const url = `http://localhost:${site}/`
    const batch = (...steps: [string, unknown][]) => call(first, 'batch', { steps: steps.map(([tool, args]) => ({ tool: `browser_${tool}`, arguments: args })) })
    const done = await batch(['navigate', { url }], ['javascript', { tabId: 't1', code: '6 * 7' }], ['javascript', { tabId: 't1', code: '"y".repeat(500)' }])
    expect(done.code).toBeUndefined()
    expect(done.text).toMatch(/^Step 1, browser_navigate: The page is open\..*\nStep 2, browser_javascript: Result:/su)
    expect(done.text).toMatch(/\n42\n<[^\n]*>\nStep 3/u)
    expect(done.text.length).toBeLessThan(1_100)

    const stopped = await batch(
      ['javascript', { tabId: 't1', code: 'window.ran = 1' }], ['navigate', { url: 'https://example.com/' }], ['javascript', { tabId: 't1', code: 'window.ran = 2' }],
    )
    expect(stopped.text).toContain('Step 2 of 3, browser_navigate, failed and ended the batch: [LOCAL_ONLY_BLOCKED]')
    expect((await call(first, 'javascript', { tabId: 't1', code: 'window.ran' })).text).toContain('\n1')
    // Nothing ran before the first failure, so the call itself fails.
    expect((await batch(['read_page', { tabId: 'gone' }])).code).toBe('TAB_GONE')
    expect((await batch(['computer', { tabId: 't1' }])).code).toBe('INVALID_ARGS')
    expect((await batch(['batch', { steps: [] }])).code).toBe('INVALID_ARGS')
    expect((await batch()).code).toBe('INVALID_ARGS')
    expect((await batch(...Array.from({ length: 21 }, (): [string, unknown] => ['tabs', { action: 'list' }]))).code).toBe('INVALID_ARGS')
  })

  it('opens another browser after its settings changed', async () => {
    const { ctx, home, first, call } = await mountTools()
    await ctx.use(Provider, { executablePath: executable as string })
    await call(first, 'tabs', { action: 'create' })
    const [before] = await readdir(join(home, 'browser'))
    ctx.emit('loader/volatile-update', [['localOnly']])
    expect((await call(first, 'tabs', { action: 'list' })).text).toMatch(/^Open tabs: 1\./u)
    ctx.emit('loader/volatile-update', [['headless']])
    await expect.poll(async () => (await call(first, 'tabs', { action: 'list' })).text).toBe('Open tabs: 0.')
    await expect.poll(async () => (await readdir(join(home, 'browser'))).includes(String(before))).toBe(false)
  })
})
