/**
 * Derives workspace, extra and platform temp roots for Seatbelt and filesystem checks. Linux runners
 * express grants separately through mounts and launcher flags.
 * @see [Modes and enforcement](../README.md#modes-and-enforcement)
 * @module dsh-sandbox/roots
 */

import { realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, relative } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SandboxExecutionPolicy } from './index.ts'

/** A workspace root or explicit directory grant cannot be enforced without changing the caller's selected path. */
export class SandboxInvalidRootError extends HarnessError {
  /**
   * @param path - the rejected path, as the caller spelled it.
   * @param detail - why the path cannot be enforced.
   * @param subject - the role of the path in the policy, as the message names it.
   */
  constructor(path: string, detail: string, subject = 'additional writable directory') {
    super(`Invalid ${subject} ${JSON.stringify(path)}: ${detail}`, 'SANDBOX_INVALID_ROOT')
    this.name = 'SandboxInvalidRootError'
  }
}

/** Resolve existing directories, rejecting aliases that differ under the host's path comparison. */
function additionalRoot(path: string): string {
  let physical: string
  let directory: boolean
  try {
    physical = realpathSync.native(path)
    directory = statSync(physical).isDirectory()
  } catch (error) {
    throw new SandboxInvalidRootError(path, `cannot read the directory: ${String(error)}`)
  }
  if (!directory) throw new SandboxInvalidRootError(path, 'expected an existing directory')
  if (relative(path, physical) !== '') {
    throw new SandboxInvalidRootError(path, `use the physical directory path ${JSON.stringify(physical)}; symlinked grants are not supported`)
  }
  return physical
}

/**
 * Resolve a granted root to the path the enforcement layer actually compares:
 * canonical (symlinks resolved), because both Seatbelt filters and the fs
 * fence's containment check match resolved paths — `/tmp` IS `/private/tmp`
 * on darwin, and an as-spelled grant would match nothing.
 * @param path - the root as configured or platform-reported.
 * @returns the canonical path, or the spelling as-is when resolution fails
 *   (a missing root matches nothing until it exists — the conservative
 *   outcome; inventing a fallback would grant a path the caller never named).
 */
export function canonicalPath(path: string): string {
  try {
    // Node's JavaScript realpath implementation lexically collapses `..`
    // before resolving a preceding symlink on some platforms. The native
    // implementation follows the filesystem's component-by-component lookup,
    // matching chdir/spawn and the enforcement layers this identity feeds.
    return realpathSync.native(path)
  } catch {
    // realpathSync.native failed: the path (or a prefix) is missing or unreadable.
    return path
  }
}

/**
 * Resolve the workspace root of a `workspace-write` policy, and refuse one that resolves elsewhere. Callers record
 * the canonical directory, so another result means that a link replaced the directory or one of its parents. A
 * command can plant such a link when it may write the parent directory, and following it would let that command
 * choose what the next one may write.
 * @param path - the policy's workspace root.
 * @returns the canonical workspace root, or the spelling as-is when resolution fails; see {@link canonicalPath}.
 * @throws {SandboxInvalidRootError} The path resolves to another directory.
 */
export function workspaceRootPath(path: string): string {
  const physical = canonicalPath(path)
  if (relative(path, physical) !== '') {
    throw new SandboxInvalidRootError(
      path,
      `it resolves to ${JSON.stringify(physical)}. A symbolic link may have replaced the workspace. Restore the directory, or open the physical directory as the workspace`,
      'sandbox workspace root',
    )
  }
  return physical
}

/**
 * The workspace-owned writable roots — the policy's workspace root plus its
 * explicit extra directories, as a canonical, deduplicated allow-list. Both
 * the workspace and every extra root are included by the filesystem fence and
 * POSIX process backends; Windows process confinement ignores extra roots.
 * This derivation is separate from each backend's platform temp policy (Seatbelt and the fs
 * fence use {@link writableRoots}; bwrap and Landlock add their own temp
 * grants).
 * @param policy - the file-effect policy to derive the allow-list from.
 * @returns the canonical workspace-owned roots; empty under `read-only`.
 * @throws {SandboxInvalidRootError} The workspace root resolves elsewhere, or an extra root cannot be inspected, is not
 *   a directory, or uses a symlink.
 */
export function workspaceWritableRoots(policy: SandboxExecutionPolicy): string[] {
  if (policy.mode !== 'workspace-write') return []
  const additional = (policy.additionalWritableRoots ?? []).map(additionalRoot)
  return [...new Set([workspaceRootPath(policy.workspaceRoot), ...additional])]
}

/**
 * The roots one confined execution may WRITE under — the mode's meaning as a
 * canonical, deduplicated allow-list. `read-only` allows nothing;
 * `workspace-write` allows the policy's workspace root, its explicit extra
 * directories, the host `/tmp`, and the per-user platform temp dir
 * (`os.tmpdir()` — the real temp area for mkstemp-family tools; omitting it
 * would deny what the mode promises).
 * @param policy - the file-effect policy to derive the allow-list from.
 * @returns the canonical writable roots; empty exactly under `read-only`.
 * @throws {SandboxInvalidRootError} See {@link workspaceWritableRoots}.
 */
export function writableRoots(policy: SandboxExecutionPolicy): string[] {
  if (policy.mode !== 'workspace-write') return []
  return [...new Set([...workspaceWritableRoots(policy), canonicalPath('/tmp'), canonicalPath(tmpdir())])]
}

/**
 * Validate, canonicalize, and deduplicate the paths a confined process must not read. Missing paths keep
 * their validated spelling so Seatbelt still denies future entries and mount-based runners can skip them.
 * @param policy - the execution policy carrying optional `denyReadPaths`.
 * @returns canonical, deduplicated absolute paths; empty when `denyReadPaths` is absent or empty.
 * @throws {SandboxInvalidRootError} An entry is relative or contains a NUL byte.
 */
export function deniedReadPaths(policy: SandboxExecutionPolicy): string[] {
  const entries = policy.denyReadPaths
  if (entries === undefined || entries.length === 0) return []
  const denied = new Set<string>()
  for (const entry of entries) {
    if (!isAbsolute(entry) || entry.includes('\0')) {
      throw new SandboxInvalidRootError(entry, 'expected an absolute path without NUL bytes', 'denied read path')
    }
    denied.add(canonicalPath(entry))
  }
  return [...denied]
}
