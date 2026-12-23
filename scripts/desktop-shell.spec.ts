/** The desktop bundles ship what the sidecar loads from disk, and the script helpers match the shell. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { SIDECAR_ARGS, SIDECAR_ENV } from './desktop-shell.ts'

const shell = resolve(import.meta.dirname, '../apps/desktop/src-tauri')
const bundle = (platform: string): Record<string, unknown> =>
  (JSON.parse(readFileSync(resolve(shell, `tauri.${platform}.conf.json`), 'utf8')) as { bundle: Record<string, unknown> }).bundle

it('places the native modules where the sidecar resolves them on each platform', () => {
  // The sidecar walks up from its own directory: Contents/MacOS on macOS, the install directory on Windows.
  expect(bundle('macos')['macOS']).toMatchObject({ files: { node_modules: 'binaries/node_modules' } })
  expect(bundle('windows')['resources']).toMatchObject({ 'binaries/node_modules/': 'node_modules/' })
  // On Linux the shell passes the resource directory through NODE_PATH.
  expect(bundle('linux')['resources']).toContain('binaries/node_modules/**/*')
  expect(readFileSync(resolve(shell, 'src/main.rs'), 'utf8')).toContain('cmd.env("NODE_PATH", files.join("node_modules"))')
})

it('lets a signed macOS app load the bundled modules without granting device access', () => {
  expect(bundle('macos')['macOS']).toMatchObject({ entitlements: 'entitlements.plist' })
  const keys = [...readFileSync(resolve(shell, 'entitlements.plist'), 'utf8').matchAll(/<key>(.+?)<\/key>/g)].map(match => match[1])
  expect(keys).toEqual(['com.apple.security.cs.allow-jit', 'com.apple.security.cs.disable-library-validation'])
})

it('starts the sidecar in checks as the shell does', () => {
  const main = readFileSync(resolve(shell, 'src/main.rs'), 'utf8')
  expect(main).toContain(`cmd.args([${SIDECAR_ARGS.map(arg => JSON.stringify(arg)).join(', ')}])`)
  for (const [name, value] of Object.entries(SIDECAR_ENV)) expect(main).toContain(`cmd.env("${name}", "${value}")`)
})
