/** Serving the DevTools frontend from files that cannot be streamed, as inside a standalone executable. */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { serveEmbedded } from '../src/host/plugin.ts'

let root: string
let server: Server

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-inspector-assets-'))
  await mkdir(join(root, 'devtools', 'chunks'), { recursive: true })
  await writeFile(join(root, 'outside.js'), 'outside')
  await writeFile(join(root, 'devtools', 'chunks', 'main.js'), 'export {}')
  const serve = serveEmbedded(pathToFileURL(join(root, 'devtools/')))
  server = createServer((req, res) => {
    serve(req, res, (error) => { res.writeHead(error === undefined ? 404 : 500).end() })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
})

afterAll(async () => {
  await new Promise((resolve) => { server.close(resolve) })
  await rm(root, { recursive: true, force: true })
})

/** Request a raw path, which `fetch` would normalize first. */
function get(path: string, method = 'GET'): Promise<{ status: number | undefined; type: string | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    httpRequest({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path, method }, (response) => {
      let body = ''
      response.setEncoding('utf8').on('data', (chunk: string) => { body += chunk })
      response.on('end', () => { resolve({ status: response.statusCode, type: response.headers['content-type'], body }) })
    }).on('error', reject).end()
  })
}

it('serves a packaged file with its content type', async () => {
  expect(await get('/chunks/main.js?v=1')).toEqual({ status: 200, type: 'text/javascript; charset=utf-8', body: 'export {}' })
  expect(await get('/chunks/main.js', 'HEAD')).toMatchObject({ status: 200, body: '' })
})

it('passes on requests for missing files, directories, malformed escapes, and files outside the frontend', async () => {
  for (const path of ['/missing.js', '/chunks', '/%E0%A4%A', '/../outside.js', '/%2e%2e/outside.js', '/..%2foutside.js']) {
    expect(await get(path), path).toMatchObject({ status: 404, body: '' })
  }
})
