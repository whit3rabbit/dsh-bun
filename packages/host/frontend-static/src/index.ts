/**
 * Serves public assets with conditional caching. Render the index for the admitted Peer without caching
 * it. HTTP requests require browser authentication and in-process callers supply the Peer.
 * An optional Content-Security-Policy accompanies the index only.
 * @see [What the server enforces](../README.md#what-the-server-enforces)
 * @module @deepseek-ai/dsh-host-frontend-static
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'

/** Stable Cordis plugin name. */
export const name = 'frontend-static'

/** Services required before the authenticated fallback seat can be claimed. */
export const inject = ['webServer', 'connection']

/** Plugin config: the dist anchor. */
export interface Config {
  /** Absolute path of index.html inside the dist root. */
  distIndex: string
  /** `Content-Security-Policy` header value sent with the index. Absent or YAML `null` sends no such header. */
  contentSecurityPolicy?: string
}

export const Config: z<Config> = z.object({
  distIndex: z.string().required(),
  contentSecurityPolicy: z.string(),
})

const HTML_MIME = 'text/html; charset=utf-8'

const MIME: Record<string, string> = {
  '.html': HTML_MIME,
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  // Launchers require an image Content-Type for the install icons.
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  // The packed VFS image. Served as its own bytes, never as a Content-Encoding:
  // the worker inflates the body itself, and a transport-level encoding would
  // leave it inflating an already-decoded archive.
  '.gz': 'application/gzip',
}

const STATIC_MISS_CODES: ReadonlySet<string | undefined> = new Set([
  'ENOENT',
  'EISDIR',
  'ENOTDIR',
])

/** File names Vite derives from the content, so one URL never changes its bytes. */
const HASHED_ASSET = /^assets\/.+-[\w-]{8}\.\w+$/

/** A dist file held in memory. */
interface DistFile {
  /** The stored bytes, a Zstandard frame when `compressed`. */
  bytes: Uint8Array<ArrayBuffer>
  compressed: boolean
  etag: string
}

/** Whether an `Accept-Encoding` value names zstd with a weight above zero. */
function acceptsZstd(header: string | null): boolean {
  return header?.split(',').some(coding => /^\s*zstd\s*(?:;\s*q=(?!0(?:\.0*)?\s*$).*)?$/i.test(coding)) ?? false
}

/** Whether the dist is inside a standalone executable, where files never change and large ones have only a `.zst` copy. */
function isEmbeddedDist(distRoot: string): boolean {
  const { Bun: bun } = globalThis as { Bun?: { isStandaloneExecutable?: boolean } }
  return bun?.isStandaloneExecutable === true && /[\\/](?:\$bunfs|~BUN)[\\/]/.test(distRoot)
}

/**
 * Read a dist file and compute its weak ETag, a SHA-1 of the uncompressed bytes: compression changes the transferred ones.
 * @param target - absolute path of the requested file.
 * @param embedded - files already read from the executable; omitted for a dist on disk.
 * @returns the file.
 */
async function readDist(target: string, embedded: Map<string, DistFile> | undefined): Promise<DistFile> {
  const known = embedded?.get(target)
  if (known !== undefined) return known
  let compressed = false
  let bytes: Uint8Array<ArrayBuffer>
  try {
    bytes = await readFile(target)
  } catch (error) {
    if (embedded === undefined || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    bytes = await readFile(`${target}.zst`)
    compressed = true
  }
  const etag = `W/"${createHash('sha1').update(compressed ? zstdDecompressSync(bytes) : bytes).digest('base64url')}"`
  const file = { bytes, compressed, etag }
  embedded?.set(target, file)
  return file
}

/** A Response body that is `bytes` itself, without the copy a buffer body gets. */
function bytesBody(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

/**
 * Answer one GET or HEAD dist request; the webserver answers any other method
 * with 405 before a resource runs. A malformed percent-escape or a filesystem
 * failure other than a missing or non-file target rejects.
 * @param request - the request; its method, URL path, `If-None-Match` and `Accept-Encoding` are read.
 * @param distRoot - absolute dist root directory (resolved by the caller).
 * @param distIndex - absolute path of index.html inside distRoot.
 * @param embedded - cache for a dist inside the executable; omitted for a dist on disk.
 * @param renderIndex - present for index requests to turn the raw index.html
 * into the served document; omitted for ordinary static files.
 * @param contentSecurityPolicy - header value for index responses; undefined sends none.
 * @returns the dist response; a HEAD response carries the GET status and
 * headers without a body. A file other than the index carries a weak ETag, and
 * a request whose `If-None-Match` equals it receives an empty 304. Such files
 * carry `cache-control: no-cache`, except that embedded files with a content
 * hash in their name are immutable. An embedded Zstandard copy is sent as it is
 * to a client that accepts it and decompressed for any other.
 */
async function serveStatic(
  request: Request, distRoot: string, distIndex: string, embedded: Map<string, DistFile> | undefined,
  renderIndex?: (html: string) => string, contentSecurityPolicy?: string,
): Promise<Response> {
  const target = resolve(normalize(join(distRoot, decodeURIComponent(new URL(request.url).pathname))))
  // Traversal rejection: the target must be distRoot itself (`/`) or stay under
  // it. `sep`, not '/': resolve() emits backslash paths on Windows, where a '/'
  // suffix would reject every legitimate subpath as traversal.
  if (target !== distRoot && !target.startsWith(distRoot + sep)) return new Response(null, { status: 403 })
  let body: string | Uint8Array<ArrayBuffer>
  let headers: Record<string, string>
  try {
    if (renderIndex !== undefined) {
      const html = await readFile(distIndex, 'utf8')
      request.signal.throwIfAborted()
      body = renderIndex(html)
      headers = {
        'content-type': HTML_MIME,
        'content-length': String(Buffer.byteLength(body)),
        ...(contentSecurityPolicy === undefined ? {} : { 'content-security-policy': contentSecurityPolicy }),
      }
    } else {
      const file = await readDist(target, embedded)
      const immutable = embedded !== undefined && HASHED_ASSET.test(target.slice(distRoot.length + 1).replaceAll(sep, '/'))
      const cache = {
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        etag: file.etag,
        ...file.compressed ? { vary: 'Accept-Encoding' } : {},
      }
      if (request.headers.get('if-none-match') === cache.etag) return new Response(null, { status: 304, headers: cache })
      const encoded = file.compressed && acceptsZstd(request.headers.get('accept-encoding'))
      body = file.compressed && !encoded ? new Uint8Array(zstdDecompressSync(file.bytes)) : file.bytes
      headers = {
        'content-type': MIME[extname(target)] ?? 'application/octet-stream',
        'content-length': String(body.byteLength),
        ...encoded ? { 'content-encoding': 'zstd' } : {},
        ...cache,
      }
    }
  } catch (error) {
    // Only absent or non-file targets are 404; other filesystem failures reach
    // the caller, which the webserver answers with 400 over HTTP.
    if (!STATIC_MISS_CODES.has((error as NodeJS.ErrnoException).code)) throw error
    return new Response(null, { status: 404 })
  }
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
  return new Response(typeof body === 'string' ? body : bytesBody(body), { status: 200, headers })
}

/**
 * Claim the webserver fallback seat with a resource serving the dist.
 * @param ctx - plugin context carrying the webServer and connection services.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const distIndex = config.distIndex
  const distRoot = dirname(distIndex)
  // The schema accepts an explicit YAML `null`, meaning unset.
  const contentSecurityPolicy = config.contentSecurityPolicy ?? undefined
  const embedded = isEmbeddedDist(distRoot) ? new Map<string, DistFile>() : undefined
  ctx.effect(() => ctx.webServer.registerFallback({
    auth: (request) => {
      const target = resolve(normalize(join(distRoot, decodeURIComponent(request.url.pathname))))
      return target === distRoot || target === distIndex ? 'required' : 'anonymous'
    },
    resource: (request, peer) => {
      request.signal.throwIfAborted()
      const target = resolve(normalize(join(distRoot, decodeURIComponent(new URL(request.url).pathname))))
      if (target !== distRoot && target !== distIndex) return serveStatic(request, distRoot, distIndex, embedded)
      // WebServer admits every index request before invoking this resource.
      const pagePeer = peer as PeerScope
      const render = (html: string): string => {
        request.signal.throwIfAborted()
        pagePeer.signal.throwIfAborted()
        return ctx.webServer.renderIndex(html, pagePeer)
          .replace(/<head(?:\s[^>]*)?>/i, open => `${open}<base href="./">`)
      }
      return serveStatic(request, distRoot, distIndex, embedded, render, contentSecurityPolicy)
    },
  }), 'frontend-static: fallback seat')
}
