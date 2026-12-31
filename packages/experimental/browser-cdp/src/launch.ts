/** Start and own one Chromium process with a throwaway profile. @module */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import { CdpConnection, pipeTransport } from './cdp.ts'
import { BrowserError } from './error.ts'

/** How to start the browser. */
export interface LaunchOptions {
  readonly executable: string
  /** Directory that holds the throwaway profiles. */
  readonly profileRoot: string
  /** Port of this browser's address proxy. */
  readonly proxyPort: number
  readonly headless: boolean
  /** Turn off Chromium's own sandbox. Only for containers that already isolate the browser. */
  readonly disableChromiumSandbox: boolean
  /** Deadline for startup and default deadline of each command. */
  readonly timeoutMs: number
  /** Time a closing browser gets before it is killed. */
  readonly shutdownGraceMs: number
}

/** A browser in use and its owner's way to let go of it. */
export interface OwnedBrowser {
  readonly connection: CdpConnection
  /** Product and version, for example `Chrome/159.0.0.0`. */
  readonly product: string
  /** Browser context that holds every page of ours; absent when the whole browser is ours. */
  readonly contextId?: string
  /** End what the owner started: the process and its profile, or only the context in a browser somebody else runs. */
  close(): Promise<void>
}

/**
 * Start of the name of every throwaway directory of this process. The start time tells it from an earlier process with
 * the same id, which is common in a restarted container.
 */
export const PROFILE_PREFIX = `ephemeral-${process.pid}-${Math.trunc(performance.timeOrigin)}-`

/**
 * Flags that keep Chromium from contacting its vendor, and send every page request through the proxy.
 * `webrtc-ip-handling-policy` is the spelling Chromium reads: with `force-` in front it is ignored and WebRTC sends
 * UDP past the proxy.
 */
const FIXED_FLAGS = [
  '--remote-debugging-pipe',
  '--proxy-bypass-list=<-loopback>',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-quic',
  '--no-first-run', '--no-default-browser-check', '--no-pings', '--no-service-autorun',
  '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps', '--disable-extensions',
  '--disable-domain-reliability', '--disable-client-side-phishing-detection', '--disable-field-trial-config', '--disable-breakpad',
  '--metrics-recording-only', '--password-store=basic', '--use-mock-keychain',
  // A restored page reports no load event.
  '--disable-back-forward-cache',
  // The two Https features load https:// first, so the site policy would refuse a site the user allowed as http://.
  '--disable-features=HttpsUpgrades,HttpsFirstBalancedMode,OptimizationHints,NetworkTimeServiceQuerying,PreconnectToSearch,AimEnabled,MediaRouter,DialMediaRouteProvider,'
  + 'Translate,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,AutofillServerCommunication',
  '--enable-features=SkipListAccountsWithoutGaiaCookies',
] as const

/**
 * Value 2 turns off prefetching and prerendering. A page loaded in advance later opens without a request, so the
 * navigation gate could judge it only after it arrived.
 */
const PREFERENCES = { net: { network_prediction_options: 2 } }

/**
 * The command line of one launch.
 * @param options - launch settings.
 * @param profile - this browser's profile directory.
 * @returns arguments after the executable.
 */
export function browserArguments(options: LaunchOptions, profile: string): string[] {
  return [
    ...FIXED_FLAGS,
    `--proxy-server=http://127.0.0.1:${options.proxyPort}`,
    `--user-data-dir=${profile}`,
    ...options.headless ? ['--headless=new'] : [],
    ...options.disableChromiumSandbox ? ['--no-sandbox'] : [],
    'about:blank',
  ]
}

/**
 * Delete profiles whose owner no longer runs. A killed host cannot delete its own.
 * @param root - directory that holds the profiles.
 * @param alive - whether a process id is in use; replaced only by tests.
 */
export async function sweepProfiles(root: string, alive: (pid: number) => boolean = isAlive): Promise<void> {
  const names = await readdir(root).catch(() => [])
  await Promise.all(names.map(async (name) => {
    const owner = /^ephemeral-(\d+)-/u.exec(name)
    if (owner === null || name.startsWith(PROFILE_PREFIX)) return
    const pid = Number(owner[1])
    if (pid !== process.pid && alive(pid)) return
    await removeProfile(join(root, name))
  }))
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error: unknown) {
    // EPERM means the process exists and belongs to another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function removeProfile(path: string): Promise<void> {
  // Chromium's helper processes can still write for a moment after the main process exits.
  await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

const MAX_STARTUP_STDERR_BYTES = 4_096

/**
 * Start a browser and wait until it answers.
 * The debugging pipe also ends the browser when this process dies, because Chromium exits when the pipe closes.
 * @param options - launch settings.
 * @param signal - cancellation before the caller owns the browser.
 * @returns the running browser.
 * @throws {BrowserError} `BROWSER_UNAVAILABLE` when it does not start; nothing is left behind.
 */
export async function launchBrowser(options: LaunchOptions, signal: AbortSignal): Promise<OwnedBrowser> {
  signal.throwIfAborted()
  await mkdir(options.profileRoot, { recursive: true, mode: 0o700 })
  await sweepProfiles(options.profileRoot)
  const profile = await mkdtemp(join(options.profileRoot, PROFILE_PREFIX))
  let child: ChildProcess
  let startupStderr = ''
  let capturingStderr = true
  const onStderr = (chunk: Buffer): void => {
    if (!capturingStderr || startupStderr.length >= MAX_STARTUP_STDERR_BYTES) return
    startupStderr += chunk.toString('utf8').slice(0, MAX_STARTUP_STDERR_BYTES - startupStderr.length)
  }
  try {
    await mkdir(join(profile, 'Default'), { mode: 0o700 })
    await writeFile(join(profile, 'Default', 'Preferences'), JSON.stringify(PREFERENCES))
    signal.throwIfAborted()
    child = spawn(options.executable, browserArguments(options, profile), {
      cwd: profile, env: scrubbedParentEnv(), stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true,
    })
    child.stderr?.on('data', onStderr)
    child.stderr?.on('error', () => {})
    // Bun has no pipes to offer until the process exists, and reports a missing program only through this event.
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', (cause) => { reject(startFailure(options.executable, cause, startupStderr)) })
    })
  } catch (error: unknown) {
    await removeProfile(profile)
    throw error
  }
  // A later error, such as a refused signal, changes nothing here: only the exit counts.
  child.on('error', () => {})
  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve()
    else child.once('close', () => { resolve() })
  })
  const connection = new CdpConnection(pipeTransport(child.stdio[3] as Writable, child.stdio[4] as Readable), options.timeoutMs)
  void exited.then(() => { connection.close() })
  let closing: Promise<void> | undefined
  const close = (graceMs: number): Promise<void> => closing ??= (async () => {
    if (graceMs > 0) await connection.send('Browser.close', {}, { timeoutMs: graceMs }).catch(() => {})
    const kill = setTimeout(() => { child.kill('SIGKILL') }, graceMs)
    await exited
    clearTimeout(kill)
    await removeProfile(profile)
  })()
  try {
    const { product } = await connection.send('Browser.getVersion', {}, { signal })
    capturingStderr = false
    child.stderr?.off('data', onStderr)
    // Drain stderr after startup so a full pipe never blocks Chromium.
    child.stderr?.resume()
    return { connection, product: String(product), close: () => close(options.shutdownGraceMs) }
  } catch (error: unknown) {
    capturingStderr = false
    // Give stderr a brief moment to finish flushing if the child exited immediately.
    await Promise.race([exited, new Promise<void>((resolve) => { setTimeout(resolve, 50) })])
    child.stderr?.off('data', onStderr)
    child.stderr?.resume()
    const captured = startupStderr
    await close(0)
    signal.throwIfAborted()
    throw startFailure(options.executable, error, captured)
  }
}

function startFailure(executable: string, cause: unknown, stderr = ''): BrowserError {
  const reason = cause instanceof Error ? cause.message : String(cause)
  const detail = stderr.trim()
  const sandboxHint = /no-sandbox|user namespaces|SUID|sandbox/iu.test(detail)
    ? ' In a container or restricted Linux host, set disableChromiumSandbox: true in your browser-cdp config.'
    : ''
  const suffix = detail === '' ? '' : ` (${detail})`
  return new BrowserError(`The browser at ${executable} did not start: ${reason}${suffix}${sandboxHint}`, 'BROWSER_UNAVAILABLE', { cause })
}
