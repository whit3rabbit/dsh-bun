/**
 * Measure the compiled CLI: startup, boot, memory, HTTP load and size.
 *
 * Usage: `bun run benchmark [--rounds <n>] [--max-busy-cores <n>] [--bun <executable>]...`
 *
 * - Without `--bun`, measures `dist/dsh-bun` and compiles it first when it is missing.
 * - Each `--bun` compiles the current source with that Bun and compares the results. Run `bun run build:binary` first:
 *   the web UI and plugin registry it generates are shared, so only the Bun version differs.
 * - `--max-busy-cores` waits until other programs use fewer cores than this, and repeats a run they disturbed.
 *
 * Every run is saved to `.dsh-report/`, including repeated ones.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { cpus, loadavg, release, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { parseArgs } from 'node:util'

/** One executable to measure. */
interface Subject {
  /** Bun version embedded in the executable. */
  bun: string
  path: string
}

/** One visit to one executable: several CLI starts, then one server. */
interface Run {
  bun: string
  round: number
  startedAt: string
  /** One-minute load average before the run. */
  loadAverage: number
  /** Cores in use just before and just after the run, when no measured process is alive. */
  busyCores: [before: number, after: number]
  /** Whether other programs exceeded `--max-busy-cores`; such a run is repeated and left out of the results. */
  disturbed: boolean
  cliHelpMs: number[]
  server: ServerRun
}

/** Measurements from one server process. */
interface ServerRun {
  bootMs: number
  /** RSS in MB at each whole second after spawn; the last sample is the idle figure. */
  rssTimelineMb: number[]
  throughputRps: number
  p95Ms: number
  p99Ms: number
  /** Requests whose connection the server or kernel closed before a response. */
  droppedRequests: number
}

const DEFAULT_ROUNDS = 5
const CLI_RUNS_PER_ROUND = 3
const BUSY_SAMPLE_MS = 1000
const RSS_SAMPLES = 5
const LOAD_REQUESTS = 1000
/** Below the macOS default listen backlog of 128: at 256 connections some are reset before the server answers. */
const LOAD_CONNECTIONS = 100

const root = process.cwd()
const isWin = process.platform === 'win32'
const ext = isWin ? '.exe' : ''

const desktopBinaryPath = join(root, 'apps', 'desktop', 'src-tauri', 'target', 'release', `dsh-desktop${ext}`)

function toDigits(value: number, digits = 1): number {
  return Number(value.toFixed(digits))
}

/**
 * Nearest-rank percentile; 0.5 over an odd number of values is the median.
 * @param values - measurements in any order.
 * @param fraction - rank between 0 and 1.
 * @returns the measurement at that rank.
 * @throws when there are no measurements.
 */
function percentile(values: number[], fraction: number): number {
  const value = [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1]
  if (value === undefined) throw new Error('percentile needs at least one measurement')
  return value
}

/**
 * Order the executables for one round. Over as many rounds as there are executables, each takes every position once; the
 * next rotation runs backwards, so none always follows the same one. Heat and background load then favor none of them.
 * @param subjects - executables to measure.
 * @param round - zero-based round.
 * @returns the same executables in this round's order.
 */
export function roundOrder<T>(subjects: readonly T[], round: number): T[] {
  const shift = round % subjects.length
  const order = [...subjects.slice(shift), ...subjects.slice(0, shift)]
  return Math.floor(round / subjects.length) % 2 === 0 ? order : order.reverse()
}

/**
 * Format measurements as a median with its interquartile range.
 * @param values - measurements in any order.
 * @param digits - decimal places.
 * @returns text such as `20.1 (19.8-20.6)`.
 */
export function summarize(values: number[], digits = 0): string {
  const at = (fraction: number): string => percentile(values, fraction).toFixed(digits)
  return `${at(0.5)} (${at(0.25)}-${at(0.75)})`
}

/** Cores in use across the machine during a short sample. */
async function sampleBusyCores(): Promise<number> {
  const read = (): { idle: number; total: number } => {
    const times = cpus().map(cpu => cpu.times)
    return {
      idle: times.reduce((sum, time) => sum + time.idle, 0),
      total: times.reduce((sum, time) => sum + time.user + time.nice + time.sys + time.idle + time.irq, 0),
    }
  }
  const before = read()
  await new Promise(r => setTimeout(r, BUSY_SAMPLE_MS))
  const after = read()
  return toDigits(cpus().length * (1 - (after.idle - before.idle) / (after.total - before.total)))
}

/** Describe the machine for the results. */
function describeHost(): string {
  const version = process.platform === 'darwin'
    ? `macOS ${spawnSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).stdout.trim()}`
    : `${process.platform} ${release()}`
  return `${cpus()[0]?.model ?? 'unknown CPU'}, ${cpus().length} cores, ${Math.round(totalmem() / 1024 ** 3)} GB, ${version} ${process.arch}`
}

function getProcessRssMb(pid: number): number {
  if (isWin) {
    try {
      const out = spawnSync('powershell', [
        '-NoProfile',
        '-Command',
        `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).WorkingSet64 / 1MB`,
      ], { encoding: 'utf8' })
      const val = parseFloat(out.stdout.trim())
      if (!isNaN(val) && val > 0) return Math.round(val * 10) / 10
    } catch {}
    return 0
  }
  // ps reports RSS in KiB on both macOS and Linux.
  const out = spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' })
  const kib = parseInt(out.stdout.trim(), 10)
  if (Number.isNaN(kib)) throw new Error(`ps returned no RSS for process ${pid}`)
  return toDigits(kib / 1024)
}

function measureCliHelp(binary: string, count: number): number[] {
  return Array.from({ length: count }, () => {
    const start = performance.now()
    const res = spawnSync(binary, ['--help'], { stdio: 'ignore' })
    if (res.status !== 0) throw new Error(`${binary} --help exited with ${String(res.status ?? res.signal)}`)
    return performance.now() - start
  })
}

async function measureServer(binary: string, home: string): Promise<ServerRun> {
  return new Promise((resolve, reject) => {
    const start = performance.now()
    const proc = spawn(binary, ['web', '--no-open', '--port', '0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, DSH_HOME: home },
    })
    // Sampling starts at spawn, so the timeline covers boot as well as the settled process.
    const timeline = (async () => {
      const samples: number[] = []
      for (let second = 1; second <= RSS_SAMPLES; second++) {
        await new Promise(r => setTimeout(r, Math.max(0, start + second * 1000 - performance.now())))
        if (proc.pid) samples.push(getProcessRssMb(proc.pid))
      }
      return samples
    })()
    // A failed boot rejects through the handlers below; this keeps the sampler from also raising an unhandled rejection.
    timeline.catch(() => {})
    proc.stderr.resume()

    let resolved = false
    let bootTime = 0
    let url = ''

    const timeout = setTimeout(() => {
      if (!resolved) {
        proc.kill()
        reject(new Error('Server boot timed out after 30 seconds'))
      }
    }, 30000)

    const onOutput = async (chunk: Buffer): Promise<void> => {
      const announced = /dsh web:\s+(https?:\/\/\S+)/.exec(chunk.toString())?.[1]
      if (announced !== undefined && !resolved) {
        url = announced
        try {
          // 1. Initial auth exchange to get session cookie
          const authRes = await fetch(url, { redirect: 'manual' })
          const cookie = authRes.headers.get('set-cookie')
          const cookieHeader = cookie ? cookie.split(';')[0] : ''

          // 2. Fetch authenticated root until HTTP 200
          const origin = new URL(url).origin
          const pageRes = await fetch(`${origin}/`, {
            headers: cookieHeader ? { Cookie: cookieHeader } : {},
          })

          if (pageRes.status === 200) {
            bootTime = performance.now() - start
            resolved = true

            const rssTimelineMb = await timeline

            // 3. HTTP load test on the settled process. Bodies are read so latency covers the full response.
            const latencies: number[] = []
            let droppedRequests = 0
            const headers = cookieHeader ? { Cookie: cookieHeader } : {}
            const loadStart = performance.now()
            let started = 0
            await Promise.all(Array.from({ length: LOAD_CONNECTIONS }, async () => {
              while (started++ < LOAD_REQUESTS) {
                const sent = performance.now()
                const res = await fetch(`${origin}/`, { headers }).catch((error: unknown) => {
                  if ((error as { code?: string }).code !== 'ECONNRESET') throw error
                  droppedRequests++
                })
                if (!res) continue
                await res.arrayBuffer()
                if (res.status !== 200) throw new Error(`Load test request returned HTTP ${res.status}`)
                latencies.push(performance.now() - sent)
              }
            }))
            const loadSeconds = (performance.now() - loadStart) / 1000

            clearTimeout(timeout)
            // The next run starts only after this server is gone.
            const exited = new Promise(r => proc.once('close', r))
            proc.kill()
            await exited
            resolve({
              bootMs: bootTime,
              rssTimelineMb,
              throughputRps: latencies.length / loadSeconds,
              p95Ms: percentile(latencies, 0.95),
              p99Ms: percentile(latencies, 0.99),
              droppedRequests,
            })
          }
        } catch (err) {
          clearTimeout(timeout)
          proc.kill()
          reject(err instanceof Error ? err : new Error(String(err)))
        }
      }
    }
    proc.stdout.on('data', (chunk: Buffer) => { void onOutput(chunk) })

    proc.on('error', (err) => {
      clearTimeout(timeout)
      reject(err)
    })

    proc.on('close', (code) => {
      if (!resolved) {
        clearTimeout(timeout)
        reject(new Error(`Server exited unexpectedly with code ${code}`))
      }
    })
  })
}

/**
 * Compile the current source with another Bun.
 * @param bun - path of the Bun executable.
 * @returns the compiled executable.
 */
function compileWith(bun: string): Subject {
  const version = spawnSync(bun, ['--version'], { encoding: 'utf8' }).stdout.trim()
  const path = join(root, 'dist', `dsh-bun-${version}${ext}`)
  console.log(`Compiling with Bun ${version}...`)
  const { status } = spawnSync(bun, ['scripts/compile-binary.ts', path], { cwd: root, stdio: 'inherit' })
  if (status !== 0) throw new Error(`Bun ${version} cannot compile the current source`)
  return { bun: version, path }
}

/** Use `dist/dsh-bun`, compiling it when it is missing. */
function defaultSubject(): Subject {
  const path = join(root, 'dist', `dsh-bun${ext}`)
  if (!existsSync(path)) {
    console.log(`[!] dist/dsh-bun${ext} not found. Compiling first...`)
    spawnSync('bun', ['run', 'build:binary'], { stdio: 'inherit' })
  }
  const version = spawnSync(path, ['--version'], { encoding: 'utf8', env: { ...process.env, BUN_BE_BUN: '1' } }).stdout.trim()
  return { bun: version, path }
}

async function measureRun(subject: Subject, round: number, maxBusyCores: number): Promise<Run> {
  let before = await sampleBusyCores()
  if (before > maxBusyCores) console.log(`Waiting: other programs use ${before} cores.`)
  while (before > maxBusyCores) before = await sampleBusyCores()
  const startedAt = new Date().toISOString()
  const loadAverage = loadavg()[0] ?? 0
  // A home per run: a shared one would let one version's caches and logs speed up or slow down the next.
  const home = mkdtempSync(join(tmpdir(), 'dsh-benchmark-'))
  try {
    const cliHelpMs = measureCliHelp(subject.path, CLI_RUNS_PER_ROUND)
    const server = await measureServer(subject.path, home)
    const after = await sampleBusyCores()
    return {
      bun: subject.bun, round, startedAt, loadAverage,
      busyCores: [before, after], disturbed: after > maxBusyCores,
      cliHelpMs, server,
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'bun': { type: 'string', multiple: true, default: [] },
      'rounds': { type: 'string', default: String(DEFAULT_ROUNDS) },
      'max-busy-cores': { type: 'string' },
    },
  })
  const rounds = Number(values.rounds)
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error('--rounds must be a positive integer')
  const maxBusyCores = values['max-busy-cores'] === undefined ? Infinity : Number(values['max-busy-cores'])
  if (!(maxBusyCores > 0)) throw new Error('--max-busy-cores must be a positive number')

  console.log('=== DeepSeek Harness (Bun Edition) Performance Benchmark ===\n')
  const subjects = values.bun.length > 0 ? values.bun.map(compileWith) : [defaultSubject()]
  // macOS checks a new executable the first time it starts, so that start is not measured.
  for (const subject of subjects) measureCliHelp(subject.path, 1)

  const host = describeHost()
  const runs: Run[] = []
  const reportPath = join(root, '.dsh-report', `benchmark-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  mkdirSync(join(root, '.dsh-report'), { recursive: true })
  for (let round = 0; round < rounds; round++) {
    // Runs are sequential: parallel servers would compete for the same cores.
    for (const subject of roundOrder(subjects, round)) {
      let run: Run
      do {
        run = await measureRun(subject, round, maxBusyCores)
        runs.push(run)
        const { server } = run
        console.log(`Round ${round + 1}, Bun ${run.bun}: help ${run.cliHelpMs.map(ms => ms.toFixed(1)).join(' / ')} ms, boot ${server.bootMs.toFixed(0)} ms, RSS ${server.rssTimelineMb.join(' / ')} MB, ${server.throughputRps.toFixed(0)} req/s, p95 ${toDigits(server.p95Ms)} ms, p99 ${toDigits(server.p99Ms)} ms, ${server.droppedRequests} dropped, load ${toDigits(run.loadAverage)}, busy cores ${run.busyCores.join(' / ')}${run.disturbed ? ', DISTURBED: repeating' : ''}`)
        // Written after every run, so an interrupted benchmark keeps its measurements.
        writeFileSync(reportPath, `${JSON.stringify({ host, driverBun: Bun.version, rounds, maxBusyCores: values['max-busy-cores'] ?? null, loadRequests: LOAD_REQUESTS, loadConnections: LOAD_CONNECTIONS, runs }, null, 2)}\n`)
      } while (run.disturbed)
    }
  }

  const row = (metric: string, cell: (kept: Run[], subject: Subject) => string): string =>
    `| **${metric}** | ${subjects.map(subject => cell(runs.filter(run => run.bun === subject.bun && !run.disturbed), subject)).join(' | ')} |`
  console.log(`\n| Metric | ${subjects.map(subject => `Bun ${subject.bun}`).join(' | ')} |`)
  console.log(`| :--- |${' :--- |'.repeat(subjects.length)}`)
  console.log(row('CLI startup (`--help`), ms', kept => summarize(kept.flatMap(run => run.cliHelpMs), 1)))
  console.log(row('Headless boot to HTTP 200, ms', kept => summarize(kept.map(run => run.server.bootMs))))
  console.log(row(`Idle memory (RSS, ${RSS_SAMPLES} s after launch), MB`, kept => summarize(kept.map(run => run.server.rssTimelineMb.at(-1) ?? 0))))
  console.log(row('HTTP throughput, requests/s', kept => summarize(kept.map(run => run.server.throughputRps))))
  console.log(row('Request latency p95, ms', kept => summarize(kept.map(run => run.server.p95Ms), 1)))
  console.log(row('Request latency p99, ms', kept => summarize(kept.map(run => run.server.p99Ms), 1)))
  console.log(row('Dropped requests', kept => String(kept.reduce((sum, run) => sum + run.server.droppedRequests, 0))))
  console.log(row('CLI executable, MB', (_, subject) => (statSync(subject.path).size / 1024 ** 2).toFixed(2)))
  if (existsSync(desktopBinaryPath)) console.log(`\nDesktop shell: ${(statSync(desktopBinaryPath).size / 1024 ** 2).toFixed(2)} MB`)
  console.log(`\nMedian (interquartile range) of ${rounds * CLI_RUNS_PER_ROUND} CLI starts and ${rounds} server boots per version, each boot followed by ${LOAD_REQUESTS} requests over ${LOAD_CONNECTIONS} connections. ${runs.filter(run => run.disturbed).length} disturbed runs repeated.`)
  console.log(`${host}. Load generator: Bun ${Bun.version}.`)
  console.log(`Raw results: ${reportPath}`)
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error('[-] Benchmark failed:', err)
    process.exit(1)
  })
}
