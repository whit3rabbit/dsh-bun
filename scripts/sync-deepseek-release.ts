/**
 * Automated upstream DeepSeek Harness release merge helper for the Bun edition.
 *
 * Usage:
 *   bun scripts/sync-deepseek-release.ts --tag dsh-v0.3.0-rc.5 [--dry-run]
 *   bun scripts/sync-deepseek-release.ts --align-versions
 *
 * `--align-versions` only sets the DSH packages to the root version, without a merge. The `sync-privacy` job runs it
 * for the packages that only the `privacy` branch has.
 *
 * `--tag` performs a `--no-commit --no-ff` merge of the requested upstream tag, resolves
 * fork-owned files, merges root/CLI/desktop and workspace `package.json` manifests
 * while preserving `"bun"` export conditions, adds missing `"bun"` conditions on
 * new packages/subpaths, sets the packages that only this fork has to the new version,
 * and bumps `apps/desktop/src-tauri/tauri.conf.json` to the numeric MAJOR.MINOR.PATCH
 * version required by Windows WiX MSI.
 *
 * Exit codes:
 *   0 — merge staged cleanly (ready for install/test/build/commit)
 *   1 — usage or unexpected git error
 *   2 — unmerged source conflicts remain (printed between CONFLICTS_START/END; merge aborted)
 */

import { execFileSync } from 'node:child_process'
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const DEEPSEEK_URL = 'https://github.com/deepseek-ai/deepseek-harness.git'

const FORK_OWNED_EXACT = new Set([
  '.github/workflows/ci.yml',
  '.github/workflows/release.yml',
  '.github/workflows/upstream-sync.yml',
  '.github/workflows/auto-release.yml',
  'AGENTS.md',
  'README.md',
  'docs/PLUGIN_COMPATIBILITY.md',
  'bun.lock',
  'lefthook.yml',
])

const UPSTREAM_OWNED_EXACT = new Set([
  'pnpm-lock.yaml',
  'python/sdk/uv.lock',
])

interface PackageJson {
  name?: string
  version?: string
  engines?: Record<string, string>
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  patchedDependencies?: Record<string, string>
  exports?: Record<string, unknown>
  [key: string]: unknown
}

function git(args: string[], allowFail = false): string {
  try {
    return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }).trim()
  } catch (err) {
    if (allowFail) return ''
    throw err
  }
}

function gitShowJson(spec: string): PackageJson {
  const raw = execFileSync('git', ['show', spec], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 })
  return JSON.parse(raw) as PackageJson
}

function parseArgs(argv: string[]): { tag: string; dryRun: boolean } {
  let tag = ''
  let dryRun = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--tag' && argv[i + 1]) {
      tag = argv[++i] ?? ''
    }
  }
  if (!tag) {
    throw new Error('Missing required --tag <dsh-v...> argument')
  }
  return { tag, dryRun }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function collectWorkspaceNames(): Set<string> {
  const names = new Set<string>(['@deepseek-ai/dsh', '@deepseek-ai/dsh-desktop'])
  const patterns = [
    'vendor/*/package.json',
    'vendor/im/*/package.json',
    'packages/*/*/package.json',
    'native/system/package.json',
    'native/system/packages/*/package.json',
    'apps/*/package.json',
  ]
  for (const file of globSync(patterns)) {
    if (file === 'apps/cli/package.json' || file === 'apps/desktop/package.json') continue
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as PackageJson
      if (parsed.name) names.add(parsed.name)
    } catch (err) {
      void err // Skip unreadable or malformed manifests during discovery.
    }
  }
  return names
}

function filterRemovedWorkspaceDeps(
  deps: Record<string, string> | undefined,
  workspaceNames: Set<string>,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, spec] of Object.entries(deps ?? {})) {
    if (spec.startsWith('workspace:') && !workspaceNames.has(name)) continue
    out[name] = spec
  }
  return out
}

function mergePatchedDependencies(rootPkg: PackageJson): void {
  if (!existsSync('pnpm-workspace.yaml')) return
  const pnpmWs = readFileSync('pnpm-workspace.yaml', 'utf8')
  const match = /patchedDependencies:\n((?:  .*\n?)+)/u.exec(pnpmWs)
  if (!match?.[1]) return
  const patched: Record<string, string> = {}
  for (const line of match[1].split('\n')) {
    const entry = /^\s+['"]?([^'":]+)['"]?:\s*(.+?)\s*$/u.exec(line)
    if (entry?.[1] && entry[2]) patched[entry[1]] = entry[2]
  }
  if (Object.keys(patched).length > 0) rootPkg.patchedDependencies = patched
}

function mergeRootPackageJson(workspaceNames: Set<string>): void {
  const ours = gitShowJson(':2:package.json')
  const theirs = gitShowJson(':3:package.json')
  const scripts: Record<string, string> = { ...ours.scripts }
  for (const [key, value] of Object.entries(theirs.scripts ?? {})) {
    if (!(key in scripts)) scripts[key] = value
  }
  const mergedDev: Record<string, string> = { ...ours.devDependencies, ...theirs.devDependencies }
  if (ours.devDependencies?.['@types/bun']) {
    mergedDev['@types/bun'] = ours.devDependencies['@types/bun']
  }
  const merged: PackageJson = {
    ...ours,
    ...(theirs.version === undefined ? {} : { version: theirs.version }),
    engines: ours.engines ?? { bun: '>=1.5.0' },
    scripts,
    devDependencies: filterRemovedWorkspaceDeps(mergedDev, workspaceNames),
  }
  mergePatchedDependencies(merged)
  writeFileSync('package.json', JSON.stringify(merged, null, 2) + '\n', 'utf8')
}

function mergeCliPackageJson(workspaceNames: Set<string>): void {
  const ours = gitShowJson(':2:apps/cli/package.json')
  const theirs = gitShowJson(':3:apps/cli/package.json')
  const deps = filterRemovedWorkspaceDeps({ ...ours.dependencies, ...theirs.dependencies }, workspaceNames)
  const sortedDeps = Object.fromEntries(Object.entries(deps).sort(([a], [b]) => a.localeCompare(b)))
  const merged: PackageJson = { ...theirs, dependencies: sortedDeps }
  writeFileSync('apps/cli/package.json', JSON.stringify(merged, null, 2) + '\n', 'utf8')
}

function mergeDesktopPackageJson(): void {
  const ours = gitShowJson(':2:apps/desktop/package.json')
  const theirs = gitShowJson(':3:apps/desktop/package.json')
  const merged: PackageJson = {
    ...theirs,
    scripts: { ...theirs.scripts, ...ours.scripts },
  }
  writeFileSync('apps/desktop/package.json', JSON.stringify(merged, null, 2) + '\n', 'utf8')
}

/**
 * Merge one value of a manifest that both sides changed, starting from upstream's version.
 *
 * Objects merge by key and arrays by item, so what this fork added or removed since the common ancestor survives. Any
 * other value that both sides changed takes upstream's version. An item this fork added follows the item that precedes
 * it in the fork, because the order of `dsh.bundle.patch` decides which layer wins.
 * @param base - the value in the common ancestor, or undefined.
 * @param ours - the value in this fork, or undefined.
 * @param theirs - the value upstream, or undefined.
 * @returns the merged value, or undefined when the entry is gone.
 */
export function mergeManifestValue(base: unknown, ours: unknown, theirs: unknown): unknown {
  const key = (value: unknown): string => JSON.stringify(value)
  if (key(ours) === key(base)) return theirs
  if (key(theirs) === key(base)) return ours
  if (isObjectRecord(ours) && isObjectRecord(theirs)) {
    const ancestor = isObjectRecord(base) ? base : {}
    const entries = [...new Set([...Object.keys(theirs), ...Object.keys(ours)])]
      .map(name => [name, mergeManifestValue(ancestor[name], ours[name], theirs[name])] as const)
      .filter(([, value]) => value !== undefined)
    // Node and Bun use the first condition that matches, so `bun` has to precede `default`.
    return Object.fromEntries([...entries.filter(([name]) => name === 'bun'), ...entries.filter(([name]) => name !== 'bun')])
  }
  if (Array.isArray(ours) && Array.isArray(theirs)) {
    const before = new Set((Array.isArray(base) ? base : []).map(key))
    const kept = new Set(ours.map(key))
    const merged: unknown[] = theirs.filter(item => !before.has(key(item)) || kept.has(key(item)))
    ours.forEach((item: unknown, at) => {
      if (before.has(key(item)) || merged.some(other => key(other) === key(item))) return
      const previous: unknown = ours.slice(0, at).reverse().find(earlier => merged.some(other => key(other) === key(earlier)))
      if (at === ours.length - 1 || previous === undefined) merged.push(item)
      else merged.splice(merged.findIndex(other => key(other) === key(previous)) + 1, 0, item)
    })
    return merged
  }
  return theirs ?? ours
}

function mergeWorkspacePackageJson(file: string): void {
  const [base, ours, theirs] = [1, 2, 3].map(stage => gitShowJson(`:${stage}:${file}`))
  writeFileSync(file, JSON.stringify(mergeManifestValue(base, ours, theirs), null, 2) + '\n', 'utf8')
}

function resolveBunSource(dir: string, target: unknown): string | null {
  if (typeof target !== 'string') return null
  if (target.includes('.browser.') || target.includes('typert.')) return null
  const match = /^\.\/lib\/(?:types\/)?(.+)\.js$/u.exec(target)
  if (!match?.[1]) return null
  const base = match[1]
  for (const candidate of [`./src/${base}.ts`, `./src/${base}.tsx`, `./src/${base}/index.ts`]) {
    if (existsSync(join(dir, candidate))) return candidate
  }
  return null
}

function patchMissingBunExports(): { dot: number; subpath: number } {
  let dot = 0
  let subpath = 0
  for (const file of globSync(['vendor/*/package.json', 'vendor/im/*/package.json', 'packages/*/*/package.json'])) {
    const dir = dirname(file)
    let pkg: PackageJson
    try {
      pkg = JSON.parse(readFileSync(file, 'utf8')) as PackageJson
    } catch (err) {
      void err // Skip unreadable manifests while scanning workspace exports.
      continue
    }
    if (!isObjectRecord(pkg.exports)) continue
    let changed = false
    for (const [key, value] of Object.entries(pkg.exports)) {
      if (key.includes('*') || key === './package.json' || key.startsWith('./src/')) continue
      if (!isObjectRecord(value) || 'bun' in value) continue
      const src = resolveBunSource(dir, value.default ?? value.import)
      if (!src) continue
      pkg.exports[key] = { bun: src, ...value }
      changed = true
      if (key === '.') dot++
      else subpath++
    }
    if (changed) writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
  }
  return { dot, subpath }
}

function updateTauriVersion(dshVersion: string | undefined): void {
  if (!dshVersion) return
  const numeric = /^(\d+\.\d+\.\d+)/u.exec(dshVersion)?.[1]
  if (!numeric) return
  const confPath = 'apps/desktop/src-tauri/tauri.conf.json'
  if (!existsSync(confPath)) return
  const conf = JSON.parse(readFileSync(confPath, 'utf8')) as Record<string, unknown>
  conf.version = numeric
  writeFileSync(confPath, JSON.stringify(conf, null, 2) + '\n', 'utf8')
}

/**
 * Set every DSH package under `packages/` and `apps/` to the release version.
 *
 * A merge brings the new version only to packages that upstream has. `check-workspace-constraints.ts` requires it of
 * the fork's own packages too.
 * @param version - the version of the merged root manifest.
 * @param root - the repository directory.
 * @returns the manifests changed, relative to `root`.
 */
export function alignPackageVersions(version: string, root = '.'): string[] {
  const changed: string[] = []
  for (const file of globSync(['packages/*/*/package.json', 'apps/*/package.json'], { cwd: root }).sort()) {
    const path = join(root, file)
    const text = readFileSync(path, 'utf8')
    const pkg = JSON.parse(text) as PackageJson
    if (!/^@deepseek-ai\/dsh(?:-|$)/u.test(pkg.name ?? '') || pkg.version === version) continue
    writeFileSync(path, JSON.stringify({ ...pkg, version }, null, 2) + '\n', 'utf8')
    changed.push(file)
  }
  return changed
}

/** Set the DSH packages to the version of the root manifest and print each manifest changed. */
function alignToRootVersion(): void {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as PackageJson
  if (!version) return
  for (const file of alignPackageVersions(version)) console.log(`Set ${file} to ${version}`)
}

const UPSTREAM_GUARD = "github.repository == 'deepseek-ai/deepseek-harness'"

/** Restrict one job's `if` value to the upstream repository, keeping a YAML anchor, quotes and `${{ }}`. */
function guardCondition(value: string): string {
  const match = /^(&\S+\s+)?(.*)$/su.exec(value.trim())
  const anchor = match?.[1] ?? ''
  let condition = (match?.[2] ?? '').trim()
  condition = /^"(.*)"$/su.exec(condition)?.[1] ?? condition
  condition = (/^\$\{\{(.*)\}\}$/su.exec(condition)?.[1] ?? condition).trim()
  return `${anchor}\${{ ${UPSTREAM_GUARD} && (${condition}) }}`
}

/** Read the `if` value that starts at line `at`, joining the more deeply indented lines of a folded one. */
function conditionAt(lines: readonly string[], at: number): { text: string; until: number } {
  const indent = (line: string | undefined): number => line?.search(/\S/u) ?? -1
  let until = at + 1
  while (indent(lines[until]) > indent(lines[at])) until++
  return { text: lines.slice(at, until).join(' '), until }
}

/** Reduce an `if` line to its value, without the folding mark that may follow a YAML anchor. */
function conditionValue(text: string): string {
  return text.replace(/^ *if:\s*/u, '').replace(/^(&\S+\s+)?>-?\s+/u, '$1').replace(/\s+/gu, ' ')
}

/**
 * Add the upstream-only guard to every job of an inherited workflow that starts by itself.
 *
 * Taking upstream's version of a conflicted workflow drops the fork's guards, and new workflows never had them.
 * Without a guard, this repository queues jobs for runners and secrets that only upstream has.
 * @param file - workflow file, rewritten in place.
 * @returns whether a job received the guard.
 */
export function guardUpstreamWorkflow(file: string): boolean {
  const lines = readFileSync(file, 'utf8').split('\n')
  const jobsLine = lines.indexOf('jobs:')
  if (jobsLine < 0) return false
  const triggers = lines.slice(0, jobsLine).join('\n')
  const startsByItself = /^ {2}(?:push|pull_request\w*|issues|issue_comment|schedule|workflow_run):/mu.test(triggers)
  if (!startsByItself) return false
  const out = lines.slice(0, jobsLine + 1)
  let changed = false
  for (let i = jobsLine + 1; i < lines.length;) {
    let end = i + 1
    if (!/^ {2}[\w-]+:\s*(?:#.*)?$/u.test(lines[i] ?? '')) {
      out.push(lines[i++] ?? '')
      continue
    }
    while (end < lines.length && !/^ {0,2}[^\s#]/u.test(lines[end] ?? '')) end++
    const job = lines.slice(i, end)
    i = end
    const at = job.findIndex(line => /^ {4}if:/u.test(line))
    if (at < 0) {
      job.splice(1, 0, `    if: ${UPSTREAM_GUARD}`)
    } else {
      const { text, until } = conditionAt(job, at)
      let value = conditionValue(text)
      // An alias repeats a condition that another job or a step defines. A job's own condition already has its guard.
      const alias = /^\*(\S+)/u.exec(value)?.[1]
      if (alias !== undefined) {
        // `- if:` opens a step; its other keys are indented like the key itself.
        const named = [...out, ...lines.slice(i)].map(line => line.replace(/^( *)- /u, '$1  '))
        const defined = named.findIndex(line => new RegExp(`^ *if:\\s*&${alias}\\s`, 'u').test(line))
        if (defined < 0) throw new Error(`${file}: no \`if\` defines the YAML anchor ${alias}`)
        const source = conditionAt(named, defined)
        value = conditionValue(source.text).replace(/^&\S+\s+/u, '')
      }
      if (value.includes('github.repository ==')) {
        out.push(...job)
        continue
      }
      job.splice(at, until - at, `    if: ${guardCondition(value)}`)
    }
    changed = true
    out.push(...job)
  }
  if (changed) writeFileSync(file, out.join('\n'), 'utf8')
  return changed
}

/**
 * Warn about jobs that call a reusable workflow in another repository.
 *
 * GitHub loads the called file before it evaluates any `if`. When this repository cannot read that file, GitHub
 * rejects the whole workflow and the run fails, so the upstream-only guard does not help.
 */
function warnExternalWorkflowCalls(): void {
  for (const file of globSync('.github/workflows/*.{yml,yaml}').sort()) {
    for (const match of readFileSync(file, 'utf8').matchAll(/^ {4}uses:\s*(?!['"]?\.\/)(\S+)/gmu)) {
      console.log(`::warning::${file} calls ${match[1] ?? ''}. If this repository cannot read it, disable the workflow in the Actions settings and list it in AGENTS.md.`)
    }
  }
}

function listUnmergedWithStatus(): Array<{ status: string; file: string }> {
  const out = git(['status', '--porcelain'], true)
  if (!out) return []
  const items: Array<{ status: string; file: string }> = []
  for (const line of out.split('\n')) {
    const status = line.slice(0, 2)
    if (!/^(DD|AU|UD|UA|DU|AA|UU)$/u.test(status)) continue
    items.push({ status, file: line.slice(3) })
  }
  return items
}

function main(): void {
  if (process.argv.includes('--align-versions')) {
    alignToRootVersion()
    return
  }

  const { tag, dryRun } = parseArgs(process.argv.slice(2))
  const currentPkg = JSON.parse(readFileSync('package.json', 'utf8')) as PackageJson
  console.log(`Current version: ${currentPkg.version ?? 'unknown'}`)
  console.log(`Target upstream tag: ${tag}`)

  if (dryRun) {
    console.log('Dry run complete; no git changes performed.')
    return
  }

  const remotes = git(['remote'])
  if (remotes.split('\n').includes('deepseek')) {
    git(['remote', 'set-url', 'deepseek', DEEPSEEK_URL])
  } else {
    git(['remote', 'add', 'deepseek', DEEPSEEK_URL])
  }

  console.log(`Fetching ${tag} from deepseek...`)
  git(['fetch', '--no-tags', 'deepseek', `refs/tags/${tag}`])

  try {
    execFileSync('git', ['merge', '--no-commit', '--no-ff', 'FETCH_HEAD'], { stdio: 'inherit' })
  } catch (err) {
    void err // Conflicts are expected and handled below.
  }

  const unmerged = listUnmergedWithStatus()
  const oursFiles: string[] = []
  const theirsFiles: string[] = []
  const removeFiles: string[] = []
  const conflictedPkgFiles: string[] = []
  let rootPkgConflicted = false
  let cliPkgConflicted = false
  let desktopPkgConflicted = false

  for (const { status, file } of unmerged) {
    if (FORK_OWNED_EXACT.has(file) || file.startsWith('apps/desktop/src-tauri/')) {
      oursFiles.push(file)
    } else if (UPSTREAM_OWNED_EXACT.has(file) || file.startsWith('.github/workflows/')) {
      theirsFiles.push(file)
    } else if (status === 'UD' && file.endsWith('/package.json')) {
      removeFiles.push(file)
    } else if (file === 'package.json') {
      rootPkgConflicted = true
    } else if (file === 'apps/cli/package.json') {
      cliPkgConflicted = true
    } else if (file === 'apps/desktop/package.json') {
      desktopPkgConflicted = true
    } else if (file.endsWith('/package.json') && status === 'UU') {
      conflictedPkgFiles.push(file)
    }
  }

  if (oursFiles.length > 0) {
    git(['checkout', '--ours', '--', ...oursFiles])
    git(['add', '--', ...oursFiles])
  }
  if (theirsFiles.length > 0) {
    git(['checkout', '--theirs', '--', ...theirsFiles])
    git(['add', '--', ...theirsFiles])
  }
  const addedWorkflows = git(['diff', '--cached', '--name-only', '--diff-filter=A', '--', '.github/workflows'], true)
  const inherited = [...theirsFiles, ...addedWorkflows.split('\n')].filter(file => file.startsWith('.github/workflows/'))
  for (const file of inherited) {
    if (guardUpstreamWorkflow(file)) {
      git(['add', '--', file])
      console.log(`Limited ${file} to the upstream repository`)
    }
  }
  warnExternalWorkflowCalls()
  if (removeFiles.length > 0) {
    git(['rm', '-f', '--', ...removeFiles])
  }

  const workspaceNames = collectWorkspaceNames()
  if (rootPkgConflicted) {
    mergeRootPackageJson(workspaceNames)
    git(['add', 'package.json'])
  }
  if (cliPkgConflicted) {
    mergeCliPackageJson(workspaceNames)
    git(['add', 'apps/cli/package.json'])
  }
  if (desktopPkgConflicted) {
    mergeDesktopPackageJson()
    git(['add', 'apps/desktop/package.json'])
  }
  for (const pkgFile of conflictedPkgFiles) {
    mergeWorkspacePackageJson(pkgFile)
    git(['add', pkgFile])
  }

  const patched = patchMissingBunExports()
  console.log(`Patched missing bun export conditions: dot=${patched.dot}, subpath=${patched.subpath}`)

  const nextPkg = JSON.parse(readFileSync('package.json', 'utf8')) as PackageJson
  updateTauriVersion(nextPkg.version)

  const remaining = git(['diff', '--name-only', '--diff-filter=U'], true)
    .split('\n')
    .filter(Boolean)

  if (remaining.length > 0) {
    console.log('CONFLICTS_START')
    for (const file of remaining) console.log(file)
    console.log('CONFLICTS_END')
    git(['merge', '--abort'], true)
    process.exit(2)
  }

  // After the conflict check: aborting the merge would leave edits to files that it did not touch.
  alignToRootVersion()

  for (const readme of ['apps/cli/README.md', 'packages/boot/app-boot/README.md']) {
    const i18nFile = readme.replace(/\.md$/u, '.i18n.yaml')
    if (existsSync(i18nFile)) {
      try {
        execFileSync('bun', ['scripts/verify-translation-pairing.ts', '--write', readme], { stdio: 'inherit' })
      } catch (err) {
        void err // Verification runs during CI; do not fail if script is skipped.
      }
    }
  }

  git(['add', '-A'])
  console.log(`Merge of ${tag} staged cleanly (version: ${nextPkg.version ?? 'unknown'}).`)
}

if (import.meta.main) main()
