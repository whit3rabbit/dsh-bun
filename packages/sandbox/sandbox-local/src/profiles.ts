/**
 * Internal Landlock and Seatbelt profile builders for the local sandbox
 * provider; `@deepseek-ai/dsh-util-bwrap` builds the bwrap profile.
 *
 * @module @deepseek-ai/dsh-sandbox-local/profiles
 */

import { readlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { grantArgs as landlockGrantArgs } from '@deepseek-ai/node-addon-system/landlock-run'
import { canonicalPath, deniedReadPaths, workspaceWritableRoots, writableRoots } from '@deepseek-ai/dsh-sandbox'
import type { SandboxPolicy } from '@deepseek-ai/dsh-sandbox'

/**
 * Build the Landlock launcher grants for one file-effect policy.
 * @param policy - file-effect policy to express as Landlock allow-list grants.
 * @returns launcher grant arguments before the trailing separator and command argv.
 */
export function landlockProfileArgs(policy: SandboxPolicy): string[] {
  // Validate denyReadPaths even though Landlock cannot enforce read-deny lists.
  deniedReadPaths(policy)
  const readWrite = ['/dev/null']
  if (policy.mode === 'workspace-write') {
    readWrite.push('/tmp', ...workspaceWritableRoots(policy))
  }
  return landlockGrantArgs({ readOnly: ['/'], readWrite })
}

/** Quote one path as an SBPL string literal. */
function sbplString(path: string): string {
  return `"${path.replaceAll('\\', String.raw`\\`).replaceAll('"', String.raw`\"`)}"`
}

/**
 * Collect the directory entries that decide where a path resolves: each component of its spelling and
 * of every link it passes through, named by physical parent. A missing component is included, because
 * creating it would decide the path too.
 * @param path - absolute path as the policy or platform spells it.
 * @param entries - receives the entries; one already present is not followed again.
 */
function collectLookupEntries(path: string, entries: Set<string>): void {
  const parent = dirname(path)
  if (parent === path) return
  collectLookupEntries(parent, entries)
  const entry = join(canonicalPath(parent), basename(path))
  if (entries.has(entry)) return
  entries.add(entry)
  let target: string
  try {
    target = readlinkSync(entry)
  } catch {
    // EINVAL: the entry is not a link. ENOENT, ENOTDIR or EACCES: nothing further resolves through it.
    return
  }
  collectLookupEntries(isAbsolute(target) ? target : `${dirname(entry)}/${target}`, entries)
}

/**
 * Build the sandbox-exec arguments and SBPL profile for one policy. The
 * workspace-owned writable roots (workspace plus explicit extra directories)
 * come from the shared {@link writableRoots} helper (canonical, deduplicated)
 * so the Seatbelt grant and the in-process fs fence
 * (`@deepseek-ai/dsh-fs-sandbox`) can never drift apart; the helper adds the
 * documented Seatbelt temp areas.
 *
 * The next command resolves the workspace and temp roots again, so a command that replaced one with a
 * link would choose what the next command may write. The profile therefore denies removing, renaming and
 * creating every entry those roots resolve through. Extra roots need no such rule:
 * {@link workspaceWritableRoots} rejects one that became a link.
 * @param policy - file-effect policy to express as an SBPL profile, with the workspace root as the caller spells it.
 * @returns sandbox-exec arguments before the trailing separator and command argv.
 */
export function seatbeltProfileArgs(policy: SandboxPolicy): string[] {
  const forms = ['(version 1)', '(allow default)', '(deny file-write*)', `(allow file-write* (literal ${sbplString('/dev/null')}))`]
  const roots = writableRoots(policy)
  if (roots.length > 0) {
    forms.push(`(allow file-write* ${roots.map(root => `(subpath ${sbplString(root)})`).join(' ')})`)
    const entries = new Set<string>()
    for (const root of [policy.workspaceRoot, '/tmp', tmpdir()]) collectLookupEntries(root, entries)
    // The last matching rule wins, so this one must follow the grants.
    forms.push(`(deny file-write-unlink file-write-create ${[...entries].map(entry => `(literal ${sbplString(entry)})`).join(' ')})`)
  }
  if (policy.network === 'none') {
    // Local sockets stay open, except the one that resolves names: a lookup sends the name to outside servers.
    forms.push('(deny network*)', '(allow network* (local unix))', '(deny network-outbound (literal "/private/var/run/mDNSResponder"))')
  }
  const denied = deniedReadPaths(policy)
  if (denied.length > 0) {
    forms.push(`(deny file-read* ${denied.map(path => `(subpath ${sbplString(path)})`).join(' ')})`)
  }
  return ['-p', forms.join(' ')]
}
