/** Bun as the package manager: which registry its configuration names, and how each command is sent to one. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse } from 'smol-toml'
import { expect, it, onTestFinished, vi } from 'vitest'
import { classifyInstallFailure } from '../src/install-failure.ts'
import { isBunCommand, readProfileRegistry, removalRegistryArguments, viewProfilePackage } from '../src/operations.ts'

const command = vi.hoisted(() => ({ run: vi.fn<(...args: unknown[]) => Promise<object>>() }))
vi.mock('execa', () => ({ execa: (...args: unknown[]) => command.run(...args) }))

const OFFICIAL = 'https://registry.npmjs.org/'
const at = (name: string): string => `https://${name}.example/`

/** A profile and a home directory, read with only the environment a case names. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'bun-registry-'))
  // Specs run on Node, which has no TOML parser of its own.
  vi.stubGlobal('Bun', { TOML: { parse } })
  onTestFinished(() => { vi.unstubAllGlobals(); command.run.mockReset(); rmSync(root, { recursive: true, force: true }) })
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  mkdirSync(join(root, 'profile'))
  const none = { BUN_CONFIG_REGISTRY: '', NPM_CONFIG_REGISTRY: '', npm_config_registry: '', XDG_CONFIG_HOME: '', NPM_CONFIG_USERCONFIG: '', npm_config_userconfig: '' }
  const read = (env: Record<string, string> = {}) => readProfileRegistry(join(root, 'profile'), {
    command: 'bun', timeoutMs: 5, env: { ...none, HOME: join(root, 'home'), USERPROFILE: join(root, 'home'), ...env },
  })
  return { root, write, read }
}

const bunfig = (url: string): string => `[install]\nregistry = "${url}"\n`

it('names the registry Bun asks, each source giving way to the one before it', async () => {
  const { root, write, read } = fixture()
  expect(await read()).toBe(OFFICIAL)
  write('home/.npmrc', `registry=${at('home-npmrc')}\n`)
  expect(await read()).toBe(at('home-npmrc'))
  write('user-npmrc', `registry=${at('userconfig')}\n`)
  expect(await read({ NPM_CONFIG_USERCONFIG: join(root, 'user-npmrc') })).toBe(at('userconfig'))
  expect(await read({ npm_config_userconfig: join(root, 'user-npmrc') })).toBe(at('userconfig'))
  // A named user file that is missing stands for an empty one, not for the home file.
  expect(await read({ NPM_CONFIG_USERCONFIG: join(root, 'missing') })).toBe(OFFICIAL)
  write('profile/.npmrc', `registry=${at('profile-npmrc')}\n`)
  expect(await read()).toBe(at('profile-npmrc'))
  write('home/.bunfig.toml', bunfig(at('home-bunfig')))
  expect(await read()).toBe(at('home-bunfig'))
  // A profile bunfig that names no registry leaves the user's in effect.
  write('profile/bunfig.toml', '[install]\nexact = true\n')
  expect(await read()).toBe(at('home-bunfig'))
  write('profile/bunfig.toml', bunfig(at('profile-bunfig')))
  expect(await read()).toBe(at('profile-bunfig'))
  expect(await read({ npm_config_registry: at('lower') })).toBe(at('lower'))
  expect(await read({ npm_config_registry: at('lower'), NPM_CONFIG_REGISTRY: at('upper') })).toBe(at('upper'))
  expect(await read({ NPM_CONFIG_REGISTRY: at('upper'), BUN_CONFIG_REGISTRY: at('bun') })).toBe(at('bun'))
  expect(command.run).not.toHaveBeenCalled()
})

it('reads the user files XDG_CONFIG_HOME names, and the home .npmrc when it holds none', async () => {
  const { root, write, read } = fixture()
  const env = { XDG_CONFIG_HOME: join(root, 'xdg') }
  write('home/.bunfig.toml', bunfig(at('home-bunfig')))
  write('home/.npmrc', `registry=${at('home-npmrc')}\n`)
  expect(await read(env)).toBe(at('home-npmrc'))
  write('xdg/.npmrc', `registry=${at('xdg-npmrc')}\n`)
  expect(await read(env)).toBe(at('xdg-npmrc'))
  write('xdg/.bunfig.toml', bunfig(at('xdg-bunfig')))
  expect(await read(env)).toBe(at('xdg-bunfig'))
})

it('reads the spellings Bun accepts and drops credentials from the URL', async () => {
  const { write, read } = fixture()
  write('profile/.npmrc', `\uFEFF; note\r\n# registry=${at('comment')}\r\nregistry=${at('first')}\r\n "registry" = "${at('last')}"\r\n@scope:registry=${at('scope')}\r\n[section]\r\nregistry=${at('section')}\r\n`)
  expect(await read()).toBe(at('last'))
  write('profile/bunfig.toml', '[install.registry]\nurl = "https://user:secret@npm.corp.example/npm"\ntoken = "secret"\n')
  expect(await read()).toBe('https://npm.corp.example/npm')
})

it.each([
  ['a variable Bun expands', 'profile/.npmrc', 'registry=https://${NPM_HOST}/\n'],
  ['an empty value', 'profile/.npmrc', 'registry=\n'],
  ['a value that is no URL', 'profile/.npmrc', 'registry=npm.corp.example\n'],
  ['a malformed bunfig', 'profile/bunfig.toml', '[install\n'],
  ['a registry table without a URL', 'profile/bunfig.toml', '[install.registry]\ntoken = "secret"\n'],
  ['a registry set in an environment file Bun loads', 'profile/.env', 'export NPM_CONFIG_REGISTRY=https://npm.corp.example/\n'],
])('answers null, never the public default, for %s', async (_name, path, text) => {
  const { write, read } = fixture()
  write(path, text)
  expect(await read()).toBeNull()
})

it('answers null for a configuration file it cannot read or has no parser for', async () => {
  const { root, write, read } = fixture()
  mkdirSync(join(root, 'profile', '.npmrc'))
  expect(await read()).toBeNull()
  rmSync(join(root, 'profile', '.npmrc'), { recursive: true })
  write('profile/bunfig.toml', bunfig(at('profile-bunfig')))
  vi.unstubAllGlobals()
  expect(await read()).toBeNull()
})

it('asks the requested registry through bun info', async () => {
  const { root } = fixture()
  command.run.mockResolvedValue({ exitCode: 0, stdout: '{}', stderr: '', timedOut: false, isCanceled: false })
  await viewProfilePackage(root, 'x@^1', { command: 'bun', fields: ['name'], timeoutMs: 5, registry: at('mirror') })
  expect(command.run.mock.lastCall?.slice(0, 2)).toEqual(['bun', ['info', 'x@^1', '--json', `--registry=${at('mirror')}`]])
  await viewProfilePackage(root, 'x@^1', { command: 'bun', fields: ['name'], timeoutMs: 5, registry: null })
  expect(command.run.mock.lastCall?.[1]).toEqual(['info', 'x@^1', '--json'])
})

it('names the removal registry in the form each package manager accepts', () => {
  expect(removalRegistryArguments({ command: 'bun' }, at('mirror'))).toEqual([`--registry=${at('mirror')}`])
  expect(removalRegistryArguments({ command: 'pnpm' }, at('mirror'))).toEqual([`--config.registry=${at('mirror')}`])
  // An executable that runs a bundled pnpm script takes pnpm's arguments.
  expect(removalRegistryArguments({ command: '/app/dsh-bun', args: ['/app/pnpm.mjs'] }, at('mirror'))).toEqual([`--config.registry=${at('mirror')}`])
  expect(removalRegistryArguments({ command: 'bun' }, null)).toEqual([])
})

it('recognizes Bun by its executable name, or as the executable running this process', () => {
  expect(['bun', '/opt/bun/bin/bun', 'C:\\tools\\bun.exe', '/Applications/DSH.app/dsh-bun'].map(name => isBunCommand(name))).toEqual([true, true, true, true])
  expect(['pnpm', '/home/bunny/bin/pnpm', '/src/dsh-bun/node_modules/.bin/pnpm'].map(name => isBunCommand(name))).toEqual([false, false, false])
  expect(isBunCommand(process.execPath)).toBe(false)
  vi.stubGlobal('Bun', {})
  onTestFinished(() => { vi.unstubAllGlobals() })
  // A compiled executable runs as Bun under whatever name it was installed.
  expect(isBunCommand(process.execPath)).toBe(true)
})

it.each([
  ['not-found', 'error: GET https://registry.npmjs.org/zz - 404'],
  ['not-found', '404 Not Found: https://registry.npmjs.org/zz'],
  ['no-matching-version', 'error: No version matching "9.9.9" found for specifier "zz" (but package exists)'],
  ['no-matching-version', 'error: Package "zz" with tag "nope" not found, but package exists'],
  ['no-matching-version', 'No matching version found'],
  ['no-matching-version', 'Dist-tag not found'],
  ['integrity', 'error: IntegrityCheckFailed extracting tarball from zz'],
  ['network', 'error: ConnectionRefused downloading package manifest zz'],
  ['network', 'ConnectionClosed: could not send the request to the registry'],
  ['network', 'error: DNSResolveFailed downloading package manifest zz'],
  ['network', 'error: GET https://registry.npmjs.org/zz - 503'],
  ['network', '503 Service Unavailable: https://registry.npmjs.org/zz'],
  ['unknown', 'error: GET https://registry.npmjs.org/zz - 403'],
  ['unknown', '401 Unauthorized: https://registry.npmjs.org/zz'],
] as const)('classifies as %s what Bun prints: %s', (kind, log) => {
  expect(classifyInstallFailure({ log })).toBe(kind)
})
