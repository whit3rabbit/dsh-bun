/**
 * Measure the official upstream `@deepseek-ai/dsh` (Node.js) with the same
 * methodology as `scripts/benchmark.ts`, so the README comparison compares one
 * machine against one machine.
 *
 * Install upstream first, then point this script at the install directory:
 *   mkdir ../upstream-dsh && cd ../upstream-dsh && npm install @deepseek-ai/dsh
 *   bun scripts/benchmark-upstream.ts --dsh-dir ../upstream-dsh
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'

interface BenchmarkResults {
  cliHelpMs: number
  serverBootToFirst200Ms: number
  idleRssMb: number
  throughputRps: number
  p95Ms: number
  p99Ms: number
  installedBytes: number
  installedMb: number
  installedFiles: number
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

const CLI_RUNS = 11
const SERVER_RUNS = 5
const RSS_SAMPLES = 5
const LOAD_REQUESTS = 1000
const LOAD_CONNECTIONS = 100

const root = resolve(import.meta.dir, '..')
const isWin = process.platform === 'win32'

/** Resolve `--dsh-dir` (the npm install of `@deepseek-ai/dsh`), falling back to the sibling directory. */
function resolveUpstreamDir(): string {
  const flag = process.argv.indexOf('--dsh-dir')
  const fromArgs = flag >= 0 ? process.argv[flag + 1] : undefined
  const dir = resolve(fromArgs ?? process.env.UPSTREAM_DSH_DIR ?? join(root, '..', 'upstream-dsh'))
  const manifest = join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  if (!existsSync(manifest)) {
    throw new Error(`@deepseek-ai/dsh is not installed under ${dir}; run: npm install @deepseek-ai/dsh`)
  }
  return dir
}

/** The JS entry the upstream `dsh` bin points at. */
function resolveUpstreamBin(upstreamDir: string): string {
  const manifestPath = join(upstreamDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { bin?: string | Record<string, string> }
  const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.dsh
  if (bin === undefined) throw new Error('@deepseek-ai/dsh package.json does not declare a bin entry')
  return join(upstreamDir, 'node_modules', '@deepseek-ai', 'dsh', bin)
}

/** Total bytes and file count of the npm install, mirroring the README's "Installed Package Size" row. */
function measureInstalledSize(upstreamDir: string): { bytes: number; files: number } {
  let bytes = 0
  let files = 0
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name))
      else if (entry.isFile()) {
        bytes += statSync(join(dir, entry.name)).size
        files++
      }
    }
  }
  walk(join(upstreamDir, 'node_modules'))
  return { bytes, files }
}

function round(value: number, digits = 1): number {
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

function median(values: number[]): number {
  return percentile(values, 0.5)
}

function spread(values: number[]): string {
  return `${round(Math.min(...values))}-${round(Math.max(...values))}`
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
  return round(kib / 1024)
}

function measureCliHelp(binJs: string): number {
  const times: number[] = []
  for (let i = 0; i < CLI_RUNS; i++) {
    const start = performance.now()
    const res = spawnSync('node', [binJs, '--help'], { stdio: 'ignore' })
    if (res.status !== 0) throw new Error(`CLI --help exited with ${String(res.status)}`)
    times.push(performance.now() - start)
  }
  console.log(`      Range over ${CLI_RUNS} runs: ${spread(times)} ms`)
  return round(median(times))
}

async function measureServer(home: string, binJs: string): Promise<ServerRun> {
  return new Promise((resolve, reject) => {
    const start = performance.now()
    const proc = spawn('node', [binJs, 'web', '--no-open', '--host', '127.0.0.1', '--port', '0'], {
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

async function main() {
  console.log('=== Official Upstream @deepseek-ai/dsh (Node.js) Performance Benchmark ===\n')
  const upstreamDir = resolveUpstreamDir()
  const binJs = resolveUpstreamBin(upstreamDir)
  // The measurements run through the real `node` binary, so report its version, not the runner's.
  const nodeVersion = spawnSync('node', ['--version'], { encoding: 'utf8' }).stdout.trim() || process.version

  // 1. Measure CLI startup
  console.log('[1/3] Measuring CLI startup (--help)...')
  const cliHelpMs = measureCliHelp(binJs)
  console.log(`      Median CLI startup: ${cliHelpMs} ms`)

  // 2. Measure Server boot to first HTTP 200 + Idle RSS + Throughput
  console.log('[2/3] Measuring headless server boot to first HTTP 200 OK, idle memory & throughput...')
  const home = mkdtempSync(join(tmpdir(), 'dsh-upstream-benchmark-'))
  const runs: ServerRun[] = []
  try {
    // Runs are sequential: parallel servers would compete for the same cores.
    for (let i = 0; i < SERVER_RUNS; i++) {
      const run = await measureServer(home, binJs)
      runs.push(run)
      console.log(`      Run ${i + 1}: boot ${round(run.bootMs)} ms, RSS ${run.rssTimelineMb.join(' / ')} MB, ${round(run.throughputRps)} req/s, p95 ${round(run.p95Ms)} ms, p99 ${round(run.p99Ms)} ms, ${run.droppedRequests} dropped`)
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
  const bootMs = round(median(runs.map(run => run.bootMs)))
  const rssTimelineMb = Array.from({ length: RSS_SAMPLES }, (_, i) => round(median(runs.map(run => run.rssTimelineMb[i] ?? 0))))
  const rssMb = rssTimelineMb.at(-1) ?? 0
  const throughputRps = round(median(runs.map(run => run.throughputRps)))
  const p95Ms = round(median(runs.map(run => run.p95Ms)))
  const droppedRequests = runs.reduce((sum, run) => sum + run.droppedRequests, 0)
  const p99Ms = round(median(runs.map(run => run.p99Ms)))
  console.log(`      Median boot to 200 OK: ${bootMs} ms`)
  console.log(`      Median RSS at T+1s..T+${RSS_SAMPLES}s: ${rssTimelineMb.join(' / ')} MB`)
  console.log(`      Median throughput: ${throughputRps} req/s (${LOAD_REQUESTS} requests over ${LOAD_CONNECTIONS} connections), p95 ${p95Ms} ms, p99 ${p99Ms} ms, ${droppedRequests} of ${LOAD_REQUESTS * SERVER_RUNS} dropped`)

  // 3. Installed package size
  console.log('[3/3] Inspecting the npm install on disk...')
  const installed = measureInstalledSize(upstreamDir)
  const installedMb = Math.round((installed.bytes / (1024 * 1024)) * 100) / 100
  console.log(`      node_modules of the npm install: ${installed.bytes.toLocaleString()} bytes (${installedMb} MB), ${installed.files.toLocaleString()} files`)

  const results: BenchmarkResults = {
    cliHelpMs,
    serverBootToFirst200Ms: bootMs,
    idleRssMb: rssMb,
    throughputRps,
    p95Ms,
    p99Ms,
    installedBytes: installed.bytes,
    installedMb,
    installedFiles: installed.files,
  }

  console.log('\n--- Measured Upstream Performance & Distribution Footprint ---\n')
  console.log('| Metric | @deepseek-ai/dsh (Measured) | Notes |')
  console.log('| :--- | :--- | :--- |')
  console.log(`| **CLI Startup (\`--help\`)** | **${results.cliHelpMs} ms** | Node ${nodeVersion} cold start of the npm bin |`)
  console.log(`| **Headless Boot to HTTP 200** | **${results.serverBootToFirst200Ms} ms** | Full Cordis kernel + \`node:http\` + auth handshake |`)
  console.log(`| **Idle Memory Footprint (RSS)** | **${results.idleRssMb} MB** | No working set trim: the \`SetProcessWorkingSetSize\` step is Bun-edition only |`)
  console.log(`| **HTTP Concurrency Throughput** | **${results.throughputRps} req/s** | \`node:http\` with ${LOAD_REQUESTS} requests over ${LOAD_CONNECTIONS} connections |`)
  console.log(`| **Request Latency (p95 / p99)** | **${results.p95Ms} ms / ${results.p99Ms} ms** | Full response body, ${droppedRequests} of ${LOAD_REQUESTS * SERVER_RUNS} requests dropped |`)
  console.log(`| **Installed Package Size** | **${results.installedMb} MB** (${results.installedFiles.toLocaleString()} files in \`node_modules\`) | Requires host Node.js (v20+) on the PATH |`)
  console.log(`\n*Medians of ${CLI_RUNS} CLI runs and ${SERVER_RUNS} server runs on ${cpus()[0]?.model ?? 'unknown CPU'}, ${process.platform} ${process.arch}, Node ${nodeVersion}.*\n`)
  console.log('Reproduction command: `bun scripts/benchmark-upstream.ts --dsh-dir <npm install of @deepseek-ai/dsh>`\n')
}

main().catch((err: unknown) => {
  console.error('[-] Benchmark failed:', err)
  process.exit(1)
})
