import { describe, expect, test } from 'bun:test'
import { spawnBunTerminal } from '../src/bun-terminal.ts'

describe('Bun.Terminal PTY backend', () => {
  test('spawns a shell, reports initial and resized stty dimensions, supports pause/resume, and exits cleanly', async () => {
    const pty = spawnBunTerminal('/bin/sh', ['-c', 'stty size; read line; echo "got:$line"; stty size'], {
      name: 'xterm-256color',
      cols: 101,
      rows: 37,
      cwd: process.cwd(),
      env: { ...process.env, TERM: 'xterm-256color' },
    })

    let output = ''
    const dataSub = pty.onData((chunk) => { output += chunk })
    const exited = new Promise<{ exitCode: number; signal?: number }>((resolve) => {
      pty.onExit(resolve)
    })

    await Bun.sleep(150)
    expect(output).toContain('37 101')

    pty.pause()
    pty.resize(120, 41)
    expect(pty.cols).toBe(120)
    expect(pty.rows).toBe(41)
    pty.write('hello\r')
    await Bun.sleep(150)
    const duringPause = output
    pty.resume()

    const outcome = await exited
    dataSub.dispose()
    expect(outcome.exitCode).toBe(0)
    expect(output.length).toBeGreaterThanOrEqual(duringPause.length)
    expect(output).toContain('got:hello')
    expect(output).toContain('41 120')
  })

  test('delivers everything in order when a listener pauses after each chunk', async () => {
    const pty = spawnBunTerminal('/bin/sh', ['-c', 'for i in 1 2 3 4 5 6; do echo L$i; sleep 0.02; done; read ack'], {
      cols: 80, rows: 24, cwd: process.cwd(), env: process.env,
    })
    let output = ''
    const complete = Promise.withResolvers<undefined>()
    pty.pause()
    pty.onData((chunk) => {
      output += chunk
      if (output.includes('L6')) complete.resolve(undefined)
      pty.pause()
      setTimeout(() => { pty.resume() }, 1)
    })
    await Bun.sleep(300) // Collects several chunks before the first delivery.
    expect(output).toBe('')
    pty.resume()
    await complete.promise
    pty.kill('SIGKILL')
    expect(output.split('\r\n').filter(Boolean)).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6'])
  })

  test('delivers all output of a program that exits at once, even while paused', async () => {
    const pty = spawnBunTerminal('/bin/sh', ['-c', 'i=0; while [ $i -lt 5000 ]; do echo line-$i; i=$((i+1)); done'], {
      cols: 80, rows: 24, cwd: process.cwd(), env: process.env,
    })
    let output = ''
    pty.onData((chunk) => { output += chunk })
    pty.pause()
    await new Promise<void>((resolve) => { pty.onExit(() => { resolve() }) })
    expect(output.split('\r\n').filter(Boolean)).toHaveLength(5000)
  })

  test('terminates a long-running process with kill()', async () => {
    const pty = spawnBunTerminal('/bin/sh', ['-c', 'sleep 30'], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: process.cwd(),
      env: { ...process.env, TERM: 'xterm-256color' },
    })

    const exited = new Promise<{ exitCode: number; signal?: number }>((resolve) => {
      pty.onExit(resolve)
    })
    await Bun.sleep(50)
    pty.kill('SIGTERM')
    const outcome = await exited
    expect(outcome.exitCode !== 0 || outcome.signal !== undefined).toBe(true)
  })
})
