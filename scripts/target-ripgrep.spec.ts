import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { copyTargetRipgrep, ripgrepPackage } from './target-ripgrep.ts'

describe('ripgrepPackage', () => {
  it.each([
    ['aarch64-apple-darwin', '@vscode/ripgrep-darwin-arm64', 'bin/rg'],
    ['x86_64-apple-darwin', '@vscode/ripgrep-darwin-x64', 'bin/rg'],
    ['x86_64-pc-windows-msvc', '@vscode/ripgrep-win32-x64', 'bin/rg.exe'],
    ['x86_64-unknown-linux-gnu', '@vscode/ripgrep-linux-x64', 'bin/rg'],
  ])('selects the package for %s', (triple, name, executable) => {
    expect(ripgrepPackage(triple)).toMatchObject({ name, executable })
  })

  it('rejects a target ripgrep is not packaged for', () => {
    expect(() => ripgrepPackage('riscv64gc-unknown-linux-gnu')).toThrow('No ripgrep executable is known')
  })
})

it('copies the installed executable for the host', () => {
  const cpu = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const triple = process.platform === 'win32' ? `${cpu}-pc-windows-msvc` : process.platform === 'darwin' ? `${cpu}-apple-darwin` : `${cpu}-unknown-linux-gnu`
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ripgrep-test-'))
  try {
    const files = ['rg.exe', 'copy.exe'].map(name => join(directory, name))
    copyTargetRipgrep(resolve(import.meta.dirname, '..'), triple, files)
    expect(execFileSync(files[0]!, ['--version'], { encoding: 'utf8' })).toMatch(/^ripgrep /)
    expect(readFileSync(files[1]!).equals(readFileSync(files[0]!))).toBe(true)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
