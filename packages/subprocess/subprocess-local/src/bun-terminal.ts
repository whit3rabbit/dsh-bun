/**
 * A PTY for executables that run without node-pty beside them, built on `Bun.spawn({ terminal })`.
 * @module
 */

import { constants } from 'node:os'
import type { IDisposable, IPty, IPtyForkOptions, IWindowsPtyForkOptions } from 'node-pty'

type Data = string
interface Exit { exitCode: number; signal?: number }

/** The members of Bun's `Subprocess` and `Terminal` used here; the package also compiles without Bun's types. */
interface BunTerminalProcess {
  readonly pid: number
  readonly exited: Promise<number>
  readonly signalCode: NodeJS.Signals | null
  readonly terminal: { write(data: string | Uint8Array): number; resize(cols: number, rows: number): void; close(): void }
  kill(signal: NodeJS.Signals): void
}

interface BunRuntime {
  Terminal?: unknown
  spawn(command: string[], options: {
    cwd: string | undefined
    env: NodeJS.ProcessEnv | undefined
    terminal: { cols: number; rows: number; name: string; data(terminal: unknown, chunk: Uint8Array): void }
  }): BunTerminalProcess
}

function bun(): BunRuntime | undefined {
  return (globalThis as { Bun?: BunRuntime }).Bun
}

/**
 * Report whether this runtime has a native PTY.
 * @returns whether {@link spawnBunTerminal} can run.
 */
export function hasBunTerminal(): boolean {
  return bun()?.Terminal !== undefined
}

/**
 * Start a command on a new pseudo-terminal, as node-pty's `spawn` does on POSIX.
 *
 * `pause()` holds output back from listeners, but Bun keeps reading: output that arrives while paused stays in memory
 * until `resume()`, without a limit. node-pty stops the program instead, so prefer it where it loads.
 * @param file - executable path or name on `PATH`.
 * @param args - arguments after the executable name.
 * @param options - terminal size, terminal name, working directory and environment.
 * @returns the running terminal.
 * @throws when the executable or working directory does not exist.
 */
export function spawnBunTerminal(
  file: string, args: string[] | string, options: IPtyForkOptions | IWindowsPtyForkOptions,
): IPty {
  const runtime = bun()
  if (runtime === undefined) throw new Error('Bun.Terminal needs the Bun runtime')
  const dataListeners = new Set<(data: Data) => void>()
  const exitListeners = new Set<(event: Exit) => void>()
  const decoder = new TextDecoder()
  const pending: Data[] = []
  let paused = false
  let exit: Exit | undefined
  let cols = options.cols ?? 80
  let rows = options.rows ?? 24

  /** Deliver in order, stopping as soon as a listener pauses the terminal. */
  const deliver = (): void => {
    while (!paused && dataListeners.size > 0) {
      const data = pending.shift()
      if (data === undefined) return
      for (const listener of dataListeners) listener(data)
    }
  }
  const receive = (data: Data): void => {
    if (data !== '') pending.push(data)
    deliver()
  }

  const child = runtime.spawn([file, ...typeof args === 'string' ? [args] : args], {
    cwd: options.cwd,
    env: options.env,
    terminal: {
      cols, rows, name: options.name ?? 'xterm-256color',
      data(_terminal, chunk) { receive(decoder.decode(chunk, { stream: true })) },
    },
  })
  void child.exited.then((exitCode) => {
    // The program is gone, so what is left is bounded, and the exit event ends the output.
    paused = false
    receive(decoder.decode())
    child.terminal.close()
    const signal = child.signalCode === null ? undefined : constants.signals[child.signalCode]
    exit = signal === undefined ? { exitCode } : { exitCode, signal }
    for (const listener of exitListeners) listener(exit)
  })

  return {
    pid: child.pid,
    get cols() { return cols },
    get rows() { return rows },
    process: file,
    handleFlowControl: false,
    onData(listener): IDisposable {
      dataListeners.add(listener)
      deliver()
      return { dispose: () => { dataListeners.delete(listener) } }
    },
    onExit(listener): IDisposable {
      exitListeners.add(listener)
      return { dispose: () => { exitListeners.delete(listener) } }
    },
    write(data) { if (exit === undefined) child.terminal.write(data) },
    resize(nextCols, nextRows) {
      if (exit !== undefined) return
      child.terminal.resize(nextCols, nextRows)
      cols = nextCols
      rows = nextRows
    },
    clear() { /* Only ConPTY keeps a screen buffer to clear. */ },
    kill(signal = 'SIGHUP') { if (exit === undefined) child.kill(signal as NodeJS.Signals) },
    pause() { paused = true },
    resume() {
      paused = false
      deliver()
    },
  }
}
