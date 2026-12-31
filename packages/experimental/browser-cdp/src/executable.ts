/** Find an installed Chromium browser without ever looking in the Session's directory. @module */

import { constants } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import { basename, delimiter, isAbsolute, join } from 'node:path'
import { BrowserError } from './error.ts'

/** The host facts discovery depends on. */
export interface ExecutableSearch {
  readonly platform: NodeJS.Platform
  readonly env: Readonly<Record<string, string | undefined>>
  readonly home: string
  /** Whether a path is an executable file. */
  readonly usable: (path: string) => Promise<boolean>
}

const MAC_APPS = [
  ['Google Chrome', 'Google Chrome'], ['Google Chrome Beta', 'Google Chrome Beta'], ['Google Chrome Canary', 'Google Chrome Canary'],
  ['Chromium', 'Chromium'], ['Microsoft Edge', 'Microsoft Edge'], ['Brave Browser', 'Brave Browser'],
  ['Vivaldi', 'Vivaldi'], ['Arc', 'Arc'],
] as const

const WINDOWS_PATHS = [
  ['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
  ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'], ['Chromium', 'Application', 'chrome.exe'],
] as const

const UNIX_COMMANDS = [
  'google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge-stable', 'microsoft-edge',
  'brave-browser', 'brave', 'vivaldi-stable', 'vivaldi',
  'com.google.Chrome', 'org.chromium.Chromium', 'com.brave.Browser', 'com.microsoft.Edge',
  'chromium-headless-shell',
] as const

/**
 * Whether a path is a file this process may run.
 * @param path - candidate path.
 * @returns false when it is missing, not a file, or not executable.
 */
export async function isExecutableFile(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return (await stat(path)).isFile()
  } catch (_missing) {
    // A candidate that cannot be inspected is not usable; discovery moves on to the next one.
    return false
  }
}

/**
 * Choose the browser to start.
 * @param configured - path from the settings, used alone when present.
 * @param search - host facts.
 * @returns an absolute path to an executable file.
 * @throws {BrowserError} `BROWSER_UNAVAILABLE` when nothing usable is installed.
 */
export async function findBrowser(configured: string | undefined, search: ExecutableSearch): Promise<string> {
  if (configured !== undefined) {
    if (isAbsolute(configured)) {
      if (await search.usable(configured)) return configured
      if (search.platform === 'darwin' && /\.app\/?$/iu.test(configured)) {
        const resolved = await resolveMacApp(configured.replace(/\/+$/u, ''), search)
        if (resolved !== undefined) return resolved
      }
    }
    throw new BrowserError(`The configured browser path is not an absolute path to an executable file: ${configured}`, 'BROWSER_UNAVAILABLE')
  }
  for (const path of candidates(search)) {
    if (await search.usable(path)) return path
  }
  throw new BrowserError('No Chrome, Chromium, Edge, or Brave browser was found. Ask the user to install one or to set its path in the browser settings.', 'BROWSER_UNAVAILABLE')
}

async function resolveMacApp(bundlePath: string, search: ExecutableSearch): Promise<string | undefined> {
  const defaultExe = join(bundlePath, 'Contents', 'MacOS', basename(bundlePath, '.app'))
  if (await search.usable(defaultExe)) return defaultExe
  if (search.usable === isExecutableFile) {
    const plist = await readFile(join(bundlePath, 'Contents', 'Info.plist'), 'utf8').catch(() => undefined)
    const match = plist === undefined ? null : /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/u.exec(plist)
    const exeName = match?.[1]?.trim()
    if (exeName !== undefined && exeName !== '' && !exeName.includes('/')) {
      const candidate = join(bundlePath, 'Contents', 'MacOS', exeName)
      if (await search.usable(candidate)) return candidate
    }
  }
  return undefined
}

function candidates({ platform, env, home }: ExecutableSearch): string[] {
  if (platform === 'darwin') {
    return ['/Applications', join(home, 'Applications')].flatMap(root =>
      MAC_APPS.map(([app, binary]) => join(root, `${app}.app`, 'Contents', 'MacOS', binary)))
  }
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(root => root !== undefined && isAbsolute(root))
    return WINDOWS_PATHS.flatMap(parts => roots.map(root => join(root as string, ...parts)))
  }
  // A relative PATH entry would resolve against the working directory, which may be an untrusted project.
  const directories = [
    '/usr/bin', '/usr/local/bin', '/snap/bin',
    '/var/lib/flatpak/exports/bin', join(home, '.local', 'share', 'flatpak', 'exports', 'bin'),
    ...(env.PATH ?? '').split(delimiter).filter(entry => isAbsolute(entry)),
  ]
  return UNIX_COMMANDS.flatMap(command => directories.map(directory => join(directory, command)))
}
