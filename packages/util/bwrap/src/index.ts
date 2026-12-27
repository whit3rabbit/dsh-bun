/**
 * Bubblewrap (`bwrap`) argument builders and stderr diagnostics for running a
 * command under one file-effect {@link SandboxPolicy}.
 *
 * @module @deepseek-ai/dsh-util-bwrap
 */

import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { deniedReadPaths, workspaceWritableRoots } from '@deepseek-ai/dsh-sandbox'
import type { RunnerFailureRule, SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import { trustedExecutable, trustedPath } from '@deepseek-ai/dsh-trusted-path'

/** Where Linux distributions install programs. */
const SYSTEM_PROGRAMS = '/usr/bin'

/**
 * Find the Bubblewrap executable without the `PATH` entries that the contents of an untrusted directory can fill. A
 * planted `bwrap` could run every command without confinement. The home directory never supplies it either, because an
 * earlier command confined to a workspace there could have written it.
 * @param directories - directories whose contents are untrusted, such as the working directory of this process.
 * @param writable - the workspace and every other root that a confined command can write in some mode. They never supply
 *   the runner.
 * @returns its absolute path, or `undefined` when no trusted entry has one.
 */
export function bwrapProgram(directories: readonly string[], writable: readonly string[] = []): string | undefined {
  const home = homedir()
  // Some system accounts have a home directory that holds the installed programs, such as `/` or `/usr/sbin`.
  const holdsSystem = trustedPath(SYSTEM_PROGRAMS, [], { writable: [home] }) !== SYSTEM_PROGRAMS
  return trustedExecutable('bwrap', directories, holdsSystem ? writable : [home, ...writable])
}

/**
 * Whether PATH has a `bwrap` but {@link bwrapProgram} refuses each one, so that a failure can name the way out.
 * @param directories - as for {@link bwrapProgram}.
 * @param writable - as for {@link bwrapProgram}.
 * @returns `false` too when no absolute PATH entry has a `bwrap`.
 */
export function onlyUntrustedBwrap(directories: readonly string[], writable: readonly string[] = []): boolean {
  return bwrapProgram(directories, writable) === undefined && trustedExecutable('bwrap', []) !== undefined
}

/**
 * Command for a runner probe that does nothing and succeeds. It names its program by path, because a bare `true` would be
 * looked up on the unfiltered `PATH`, where a planted one could run or fail the probe.
 */
export const RUNNER_PROBE_COMMAND: readonly string[] = ['/bin/sh', '-c', ':']

/**
 * Case-insensitive stderr substrings produced by a file effect that the
 * profile's read-only binds deny (the `EROFS` text).
 */
export const BWRAP_DENIAL_SIGNATURES: readonly string[] = ['read-only file system']

/**
 * Bubblewrap's fatal diagnostic prefix. The rule has no exit-code gate because
 * Bubblewrap does not reserve an exit status for its own failures.
 */
export const BWRAP_RUNNER_FAILURE_RULES: readonly RunnerFailureRule[] = [{ fatalSignatures: ['bwrap: '] }]

/**
 * Build the Bubblewrap profile arguments for one policy: a read-only host root, a fresh `/dev`, and
 * `/proc` from a private PID namespace, with the sandbox ending when its parent exits. `network: 'none'`
 * isolates the network namespace (`--unshare-net`). `workspace-write` adds an ephemeral `/tmp` and a
 * writable bind for each canonical workspace-owned root. Existing `denyReadPaths` entries are hidden
 * behind a read-only empty tmpfs (directories) or `/dev/null` (files); missing entries are skipped.
 * @param policy - policy to express as Bubblewrap mounts and namespaces.
 * @returns profile arguments before the trailing `--` separator and command argv.
 * @throws {SandboxInvalidRootError} A `workspace-write` extra root cannot be
 *   inspected, is not a directory, or uses a symlink, or a `denyReadPaths` entry is relative or contains NUL.
 */
export function bwrapProfileArgs(policy: SandboxPolicy): string[] {
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']
  if (policy.network === 'none') args.push('--unshare-net')
  if (policy.mode === 'workspace-write') {
    args.push('--tmpfs', '/tmp')
    for (const root of workspaceWritableRoots(policy)) args.push('--bind', root, root)
  }
  for (const path of deniedReadPaths(policy)) {
    let info: ReturnType<typeof statSync>
    try {
      info = statSync(path)
    } catch (_missing) {
      // Missing entries cannot be mounted over; skip them without failing launch.
      continue
    }
    if (info.isDirectory()) args.push('--tmpfs', path, '--remount-ro', path)
    else if (info.isFile()) args.push('--ro-bind', '/dev/null', path)
  }
  return args
}

/**
 * Build the Bubblewrap runner invocation for one file-effect policy.
 * @param program - absolute path of the Bubblewrap executable, from {@link bwrapProgram}.
 * @param policy - file-effect policy to express as Bubblewrap mounts.
 * @returns the program and {@link bwrapProfileArgs}, before the
 *   trailing `--` separator and command argv.
 * @throws {SandboxInvalidRootError} A `workspace-write` extra root cannot be
 *   inspected, is not a directory, or uses a symlink.
 */
export function bwrapRunnerArgv(program: string, policy: SandboxPolicy): string[] {
  return [program, ...bwrapProfileArgs(policy)]
}
