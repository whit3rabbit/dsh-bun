/**
 * Mounts the Web frontend and announces its entry URL. A configured publicUrl replaces the bind address in
 * announcements. Warn on non-loopback HTTP exposure.
 * @see [Listening, trust, and public deployments](../README.md#listening-trust-and-public-deployments)
 * @module @deepseek-ai/dsh-web-app
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { auditStartupEntries } from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-client-connection'
import * as FrontendStatic from '@deepseek-ai/dsh-host-frontend-static'
import { bindUrlHost, isLoopbackHost, type WebEntryUrl } from '@deepseek-ai/dsh-host-webserver'
import { launchedThroughSsh, launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import { homeDirectories, trustedExecutable, trustedPathEnvironment } from '@deepseek-ai/dsh-trusted-path'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-shell-env'
import { parsePublicUrl } from './public-url.ts'

/** The Web GUI this process serves, provided by the `web-runtime` row. */
export interface WebApp {
  /**
   * The URL this GUI advertises, also used for `DSH_WEB_URL` and the startup URL line.
   * @returns the configured `publicUrl`, otherwise the listener origin.
   */
  getAdvertisedUrl(): string
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The Web GUI this process serves; absent when no Web runtime is mounted. */
    webApp: WebApp
  }
}

/** Stable Cordis plugin name. */
export const name = 'web-app'

const ANNOUNCED_ROOTS = new WeakSet<Context>()

/** Services required before the web runtime can mount. */
export const inject = ['webServer']

/** Plugin config: composed deployment settings plus per-invocation command-line values. */
export interface Config {
  /** Permit default-browser handoff after the Loader tree settles; an SSH launch suppresses it. */
  openBrowser: boolean
  /** Print the URL lines on activation; a non-interactive layer can turn them off. */
  printUrl: boolean
  /**
   * Register the `DSH_WEB_URL` bash variable naming this GUI. A one-shot
   * non-interactive layer can turn it off when its user is not in the GUI.
   */
  surfaceContext: boolean
  /**
   * Canonical HTTP(S) root to advertise in the printed and opened URL,
   * `DSH_WEB_URL`, and `webApp.getAdvertisedUrl()`, which supplies the Web GUI
   * URL in agent runtime context, e.g. `https://app.example/ui/`, normalized to end in `/`. Configures no routing
   * or authentication; see [public deployments](../README.md#public-deployments).
   * Absent or YAML `null` advertises the bind-address URL.
   */
  publicUrl?: string
  /**
   * `Content-Security-Policy` header value for the Web page, which limits the origins the page may load from or
   * connect to. Absent or YAML `null` sends no such header.
   */
  contentSecurityPolicy?: string
}

export const Config: z<Config> = z.object({
  openBrowser: z.boolean().default(true),
  printUrl: z.boolean().default(true),
  surfaceContext: z.boolean().default(true),
  publicUrl: z.transform(z.string(), value => parsePublicUrl(value).href),
  contentSecurityPolicy: z.string(),
})

/** Environment variable naming the advertised URL of this Web GUI. */
const DSH_WEB_URL = 'DSH_WEB_URL' as const

let BROWSER_OPENER_MODULE = ''
try {
  BROWSER_OPENER_MODULE = import.meta.resolve('open')
} catch {}

const BROWSER_OPENER_PROGRAM = `
try {
  const { default: open } = await import(${JSON.stringify(BROWSER_OPENER_MODULE || 'open')})
  const launcher = await open(process.argv[1])
  if (process.platform === 'win32') {
    // open resolves at PowerShell spawn; keep it referenced until that launcher hands the URL to Windows.
    const code = launcher.exitCode ?? await new Promise((resolve, reject) => {
      function onError(error) {
        launcher.off('close', onClose)
        reject(error)
      }
      function onClose(code) {
        launcher.off('error', onError)
        resolve(code)
      }
      launcher.ref()
      launcher.once('error', onError)
      launcher.once('close', onClose)
    })
    if (code !== 0) throw new Error('browser operating-system launcher exited with code ' + String(code))
  }
  process.exitCode = 0
} catch (error) {
  // The parent turns this exit into the manual-URL warning.
  console.error(error)
  process.exitCode = 1
}
`

/**
 * Dist location is workspace knowledge of this bundle: anchored on the
 * frontend package manifest, not configured. Existence is a request-time
 * concern — the fallback owner reads files per request, so a composition
 * whose page never reaches the fallback seat (the static worker preview
 * ships its own page and carries no dist) boots without one.
 */
function resolveDistIndex(): string {
  // A compiled executable embeds its own page beside this module. The working directory is never searched, because it
  // may hold a page from an unreviewed repository.
  if (import.meta.url.startsWith('file:')) {
    const embedded = fileURLToPath(new URL('./web-dist/index.html', import.meta.url))
    if (existsSync(embedded)) return embedded
  }

  const candidates: string[] = []
  try {
    const require = createRequire(import.meta.url)
    candidates.push(join(dirname(require.resolve('@deepseek-ai/dsh-web-frontend/package.json')), 'dist', 'index.html'))
  } catch {}

  const execDir = dirname(process.execPath)

  candidates.push(
    join(execDir, 'binaries', 'web-dist', 'index.html'),
    join(execDir, 'web-dist', 'index.html'),
    join(execDir, 'dist', 'index.html'),
    join(execDir, '..', 'binaries', 'web-dist', 'index.html'),
    join(execDir, '..', 'web-dist', 'index.html'),
    join(execDir, '..', 'Resources', 'web-dist', 'index.html'),
    join(execDir, '..', 'Resources', 'binaries', 'web-dist', 'index.html'),
    join(execDir, 'apps', 'web', 'dist', 'index.html'),
    join(execDir, '..', 'apps', 'web', 'dist', 'index.html'),
  )

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }

  if (candidates.length > 0 && candidates[0]) {
    return candidates[0]
  }

  throw new Error('web-app: @deepseek-ai/dsh-web-frontend is not resolvable from this composition')
}

/**
 * Environment of the browser opener: no Harness credentials, and no PATH entry that the start directory or a confined
 * command can fill. The opener receives the login token and starts further programs by name.
 */
function openerEnvironment(): Record<string, string | undefined> {
  return trustedPathEnvironment(scrubbedParentEnv(), [process.cwd()], homeDirectories())
}

/** The operating system's own opener by absolute path, for a standalone executable, which cannot run the `open` package. */
function platformOpener(url: string): [program: string, args: string[]] {
  if (process.platform === 'win32') {
    // Windows also looks for a bare name in the working directory, whatever PATH holds.
    return [win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), ['/c', 'start', '', url]]
  }
  if (process.platform === 'darwin') return ['/usr/bin/open', [url]]
  const program = trustedExecutable('xdg-open', [process.cwd()], homeDirectories())
  if (program === undefined) throw new Error('xdg-open is not installed outside the home directory')
  return [program, [url]]
}

/** Start the maintained platform opener without forwarding Harness credentials. */
function spawnBrowserLauncher(url: string): ChildProcess {
  return spawn(process.execPath, [
    '--input-type=module',
    '--eval', BROWSER_OPENER_PROGRAM,
    '--', url,
  ], {
    env: openerEnvironment(),
    stdio: ['ignore', 'inherit', 'pipe'],
  })
}

/** Hand one URL to the operating system's default browser. */
async function openBrowser(url: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (!BROWSER_OPENER_MODULE || Boolean((process as unknown as { isBun?: boolean }).isBun) || typeof (globalThis as unknown as { Bun?: unknown }).Bun !== 'undefined') {
    const [program, args] = platformOpener(url)
    spawn(program, args, { detached: true, env: openerEnvironment(), stdio: 'ignore' }).unref()
    return
  }
  const launcher = spawnBrowserLauncher(url)
  let launcherStderr = ''
  launcher.stderr?.setEncoding('utf8')
  launcher.stderr?.on('data', (chunk: string) => { launcherStderr += chunk })
  await new Promise<void>((resolve, reject) => {
    const abort = (): void => { launcher.kill() }
    function onError(error: Error): void {
      launcher.off('close', onClose)
      signal?.removeEventListener('abort', abort)
      reject(error)
    }
    function onClose(code: number | null): void {
      launcher.off('error', onError)
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) {
        reject(signal.reason instanceof Error ? signal.reason : new Error('Browser handoff cancelled', { cause: signal.reason }))
        return
      }
      if (code !== 0) {
        const firstLine = launcherStderr.trim().split(/\r?\n/u)[0]
        const reason = firstLine === undefined || firstLine === ''
          ? `browser launcher exited with code ${String(code)}`
          : firstLine.replace(/^(?:[A-Za-z]*Error):\s*/u, '')
        reject(new Error(reason))
        return
      }
      if (launcherStderr !== '') process.stderr.write(launcherStderr)
      resolve()
    }
    launcher.once('error', onError)
    launcher.once('close', onClose)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}

/** Test hooks for the built dist and native browser handoff; production never mutates them. */
export const internals: {
  resolveDistIndex: () => string
  openBrowser: (url: string, signal?: AbortSignal) => Promise<void>
} = { resolveDistIndex, openBrowser }

/**
 * Mount the Web runtime: dist serving, the bash runtime variable, entry URL
 * publication, and the default-browser handoff.
 * @param ctx - plugin context carrying the webServer service.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  // The schema validates a present string; an explicit YAML `null` bypasses
  // the string transform and reaches here, meaning unset.
  const publicUrl = config.publicUrl ?? undefined
  const boundHost = ctx.webServer.host
  if (publicUrl === undefined && bindUrlHost(boundHost) === undefined) {
    throw new Error(
      `web-app: bind address ${JSON.stringify(boundHost)} carries an interface zone id, which no URL can express;`
      + ' pass --public-url with the root browsers actually reach it through',
    )
  }
  if (ctx.webServer.protocol === 'http:' && !isLoopbackHost(boundHost)) {
    console.warn(`dsh web: listening on ${boundHost} over plain HTTP; restrict this port to a trusted proxy or network`)
  }
  // The bind URL belongs to this host. Under SSH, the operator reaches it
  // through a local forwarding address that this process cannot derive.
  const handoffBrowser = config.openBrowser && !launchedThroughSsh(launchEnvironmentOf(ctx))
  /** The advertised root: the canonical `publicUrl`, or the listener's own origin. */
  const appRootUrl = (): string => publicUrl ?? ctx.webServer.getOrigin()
  ctx.provide('webApp', { getAdvertisedUrl: appRootUrl } satisfies WebApp)
  const contentSecurityPolicy = config.contentSecurityPolicy ?? undefined
  ctx.use(FrontendStatic, {
    distIndex: internals.resolveDistIndex(),
    ...(contentSecurityPolicy === undefined ? {} : { contentSecurityPolicy }),
  })
  if (config.surfaceContext) {
    ctx.inject(['shellEnv'], (runtimeCtx) => {
      runtimeCtx.shellEnv.register({
        name: 'web-runtime',
        variables: {
          [DSH_WEB_URL]: { description: 'Advertised URL of the DeepSeek Harness Web GUI serving this session.' },
        },
        resolve: () => ({ [DSH_WEB_URL]: appRootUrl() }),
      })
    })
  }
  if (config.printUrl || handoffBrowser) {
    const lifetime = new AbortController()
    let opening: Promise<void> | undefined
    ctx.effect(() => async () => {
      lifetime.abort()
      await opening
    }, 'web-app: startup handoff')
    const root = ctx[Context.root]
    // The injected server remains accessible while dependents delay our disposer.
    const stopping = () => lifetime.signal.aborted || !ctx.fiber.isLive || !root.fiber.isLive
    const announceReady = (): void => {
      if (stopping() || ANNOUNCED_ROOTS.has(root)) return
      // The launcher can withdraw the server value while the audit is pending.
      const services: Partial<Context> = ctx
      const server = services.webServer
      if (server === undefined) return
      const entries: WebEntryUrl[] = []
      ctx.emit(server, 'webserver/entry-url', appRootUrl(), entries)
      ANNOUNCED_ROOTS.add(root)
      if (config.printUrl) {
        for (const entry of entries) console.log(`${entry.label}: ${entry.url}`)
      }
      // Give the event loop 1 tick to settle, then purge initialization memory
      const trimMemory = async (): Promise<void> => {
        const globalBun = (globalThis as unknown as { Bun?: { gc?: (sync?: boolean) => void } }).Bun
        if (typeof globalBun !== 'undefined' && typeof globalBun.gc === 'function') {
          globalBun.gc(true) // Synchronous JSC GC + mimalloc heap sweep
        }
        if (process.platform === 'win32' && 'Bun' in globalThis) {
          try {
            const { dlopen, FFIType } = await import('bun:ffi')
            // Both sizes are SIZE_T; (SIZE_T)-1 asks Windows to empty the working set.
            const kernel32 = dlopen('kernel32.dll', {
              GetCurrentProcess: { args: [], returns: FFIType.ptr },
              SetProcessWorkingSetSize: { args: [FFIType.ptr, FFIType.i64, FFIType.i64], returns: FFIType.i32 },
            })
            kernel32.symbols.SetProcessWorkingSetSize(kernel32.symbols.GetCurrentProcess(), -1, -1)
            kernel32.close()
          } catch {}
        }
      }
      setTimeout(() => { void trimMemory() }, 1500)
      const entry = entries.find(entry => entry.open)
      if (handoffBrowser && entry !== undefined) {
        console.log('dsh web: opening the default browser; pass --no-open to disable')
        opening = internals.openBrowser(entry.url, lifetime.signal).catch((error: unknown) => {
          if (lifetime.signal.aborted) return
          const reason = (error instanceof Error ? error.message : String(error)).replaceAll(entry.url, '[login URL]')
          console.error(`web-app: could not open the default browser because ${reason}; use the dsh web URL printed at startup`)
        })
      }
    }
    const settled = ctx.get('loader')?.await()
    if (settled === undefined) announceReady()
    else {
      void settled.then(async () => {
        if (stopping()) return
        await auditStartupEntries(root, 'dsh web', () => {})
        announceReady()
      }).catch(() => {
        // The Loader/startup audit owns failure diagnostics; failed startup remains unpublished.
      })
    }
  }
}
