/**
 * Type-check the host and client programs with `bun check` and fail on diagnostics missing from the baseline.
 *
 * Each program reads the sources of every package it reaches, including packages written for the other program and for
 * other compiler options, so some diagnostics do not describe a defect. The baseline records how many diagnostics of
 * each code every file had; a file may not gain any.
 *
 * Results are saved under `node_modules/.cache`, so a repeated run checks only what a change affects. The checker trusts
 * those files; pass `--force` to check everything.
 *
 * Usage: `bun scripts/check-types.ts [--update] [--force]`. `--update` rewrites the baseline.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const BASELINE = resolve(root, 'scripts', 'check-types.baseline.json')
const PROJECTS = ['tsconfig.check.host.json', 'tsconfig.check.client.json']
const CACHE = resolve(root, 'node_modules', '.cache', 'check-types')

/** One reported diagnostic; `key` is its file and code, which stay the same when lines move. */
export interface Diagnostic {
  readonly key: string
  readonly text: string
}

/** Accepted number of diagnostics for each `key`. */
export type Baseline = Readonly<Record<string, number>>

/**
 * Parse `bun check --no-pretty --all` output.
 * @param output - combined standard output and standard error.
 * @param status - process exit status.
 * @returns the diagnostics this repository is responsible for.
 * @throws when the parsed diagnostics do not account for the exit status and the reported total.
 */
export function parseCheckOutput(output: string, status: number | null): Diagnostic[] {
  const summary = output.search(/^Found \d+ errors?\b/mu)
  const body = summary === -1 ? output : output.slice(0, summary)
  const total = summary === -1 ? 0 : Number(/\d+/u.exec(output.slice(summary))?.[0])
  const diagnostics = body.split(/^(?=\S.*\(\d+,\d+\): error TS\d+: )/mu).flatMap((text) => {
    const match = /^(\S.*)\(\d+,\d+\): error (TS\d+): /u.exec(text)
    return match === null ? [] : [{ key: `${String(match[1])} ${String(match[2])}`, text: text.trimEnd() }]
  })
  if (diagnostics.length !== total || (status === 0) !== (total === 0)) {
    throw new Error(`bun check exited with ${String(status)} and reported ${String(total)} errors, but ${String(diagnostics.length)} were parsed:\n${output}`)
  }
  return diagnostics.filter(({ key, text }) =>
    // Vendored packages keep their upstream compiler options, which are looser than these programs'.
    !key.startsWith('vendor/')
    // Bun adds a required `preconnect` to `typeof fetch`; upstream tests assign plain functions to that type.
    && !text.includes("Property 'preconnect' is missing in type"))
}

/**
 * Count diagnostics by key.
 * @param diagnostics - parsed diagnostics.
 * @returns the counts, ordered by key.
 */
export function countByKey(diagnostics: readonly Diagnostic[]): Baseline {
  const counts = new Map<string, number>()
  for (const { key } of diagnostics) counts.set(key, (counts.get(key) ?? 0) + 1)
  return Object.fromEntries([...counts].sort(([a], [b]) => a < b ? -1 : 1))
}

/**
 * Select the diagnostics of every key that exceeds its accepted count.
 * @param diagnostics - parsed diagnostics.
 * @param baseline - accepted counts.
 * @returns all diagnostics of each exceeded key, because the new one cannot be told apart from the accepted ones.
 */
export function beyondBaseline(diagnostics: readonly Diagnostic[], baseline: Baseline): Diagnostic[] {
  const counts = countByKey(diagnostics)
  return diagnostics.filter(({ key }) => (counts[key] ?? 0) > (baseline[key] ?? 0))
}

/**
 * Check one program.
 * @param project - tsconfig file name at the repository root.
 * @returns its diagnostics.
 */
function check(project: string): Diagnostic[] {
  const args = ['check', '--no-script', '-p', project, '--all', '--no-pretty', '--incremental', '--tsBuildInfoFile', resolve(CACHE, `${project}.tsbuildinfo`)]
  if (process.argv.includes('--force')) args.push('--force')
  const run = spawnSync(process.execPath, args, {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  })
  if (run.error) throw run.error
  return parseCheckOutput(run.stdout + run.stderr, run.status)
}

if (import.meta.main) {
  const results = PROJECTS.map(project => ({ project, diagnostics: check(project) }))
  if (process.argv.includes('--update')) {
    const updated = Object.fromEntries(results.map(({ project, diagnostics }) => [project, countByKey(diagnostics)]))
    writeFileSync(BASELINE, `${JSON.stringify(updated, null, 2)}\n`)
  }
  const baselines = JSON.parse(readFileSync(BASELINE, 'utf8')) as Record<string, Baseline | undefined>
  for (const { project, diagnostics } of results) {
    const added = beyondBaseline(diagnostics, baselines[project] ?? {})
    for (const { text } of added) console.error(text)
    console.log(`${project}: ${String(added.length)} diagnostics beyond the baseline, ${String(diagnostics.length)} in total`)
    if (added.length > 0) process.exitCode = 1
  }
}
