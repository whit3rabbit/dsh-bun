import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CUA_APPLICATION, CUA_ARCHITECTURES, CUA_MANIFEST, cuaApplicationDigest } from './cua-helper/payload.ts'
import { verifyMacosCuaHelper, verifyPublishedCuaHelper } from './macos-cua-helper.ts'

const TEAM = 'NAN929V4UM'
let root: string

/** Write a complete package whose applications match their receipts; only the signature is missing. */
function publish(version: string, teamId: string): void {
  const applications = CUA_ARCHITECTURES.map((architecture) => {
    const directory = join(root, 'native/bin', `darwin-${architecture}`)
    const staged = join(directory, 'staged', CUA_APPLICATION)
    for (const file of ['Info.plist', 'Resources/DSHComputerUse.icns', '_CodeSignature/CodeResources', 'MacOS/dsh-cua-native', 'Helpers/dsh-app-cast-helper']) {
      const path = join(staged, 'Contents', file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, architecture)
      if (/^(?:MacOS|Helpers)\//u.test(file)) chmodSync(path, 0o755)
    }
    const bundle = cuaApplicationDigest(staged)
    renameSync(join(directory, 'staged'), join(directory, bundle))
    writeFileSync(join(directory, 'current.json'), JSON.stringify({ bundle }))
    return { architecture, bundle }
  })
  writeFileSync(join(root, CUA_MANIFEST), JSON.stringify({
    schemaVersion: 2, sourceDigest: 'a'.repeat(64), buildKey: 'b'.repeat(64), version, commit: 'c'.repeat(40), teamId, applications,
  }))
}

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'dsh-cua-helper-test-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

it('accepts the expected version and signer', () => {
  publish('1.0.0', TEAM)
  expect(() => { verifyPublishedCuaHelper(root, '1.0.0') }).not.toThrow()
})

it('rejects another version, whose protocol can differ', () => {
  publish('1.0.1', TEAM)
  expect(() => { verifyPublishedCuaHelper(root, '1.0.0') }).toThrow('contains the helper 1.0.1, expected 1.0.0')
})

it('rejects another signer', () => {
  publish('1.0.0', 'AAAAAAAAAA')
  expect(() => { verifyPublishedCuaHelper(root, '1.0.0') }).toThrow('signed by team AAAAAAAAAA')
})

it('rejects a package without the Intel application', () => {
  publish('1.0.0', TEAM)
  rmSync(join(root, 'native/bin/darwin-x64'), { recursive: true })
  expect(() => { verifyPublishedCuaHelper(root, '1.0.0') }).toThrow('unexpected architecture directories')
})

it.runIf(process.platform === 'darwin')('rejects a complete application that nobody signed', () => {
  publish('1.0.0', TEAM)
  expect(() => { verifyMacosCuaHelper(join(root, 'native/bin/darwin-arm64')) }).toThrow('codesign')
})
