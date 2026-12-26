// Runs inside dsh in the image and prints one `PROBE <name> ok|FAIL` line per capability that tool calls depend on.
import { createRequire } from 'node:module'

export const inject = ['subprocess', 'sandbox', 'tools']

function expect(condition, detail) {
  if (!condition) throw new Error(detail)
}

export function apply(ctx) {
  const shell = async (argv) => {
    const child = ctx.subprocess.spawn({ argv, cwd: '/workspace', graceMs: 500, stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' } })
    let output = ''
    child.stdout.on('data', (data) => { output += data })
    child.stderr.on('data', (data) => { output += data })
    await child.done
    return output
  }
  const checks = {
    async terminal() {
      const terminal = await ctx.subprocess.spawnTerminal({
        argv: ['/bin/bash', '-c', 'tty'], cwd: '/workspace', rows: 24, cols: 80, terminalType: 'xterm-256color', graceMs: 500,
      })
      let output = ''
      terminal.output.on('data', (data) => { output += data })
      await terminal.done
      expect(output.includes('/dev/pts/'), output)
    },
    async images() {
      const sharp = createRequire(process.execPath)('sharp')
      const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer()
      expect(png.length > 0, 'empty image')
    },
    async sandbox() {
      const script = 'echo x > /workspace/inside && echo wrote-inside; (echo x > "$HOME/outside") 2>/dev/null || echo denied-outside'
      const confined = await ctx.sandbox.confine(['/bin/sh', '-c', script], { mode: 'workspace-write', workspaceRoot: '/workspace' })
      const output = await shell([...confined.argv])
      expect(output.includes('wrote-inside') && output.includes('denied-outside'), output)
      const restricted = await ctx.sandbox.confine(['/bin/sh', '-c', 'echo ok'], {
        mode: 'workspace-write',
        workspaceRoot: '/workspace',
        network: 'none',
        denyReadPaths: ['/home/dsh/.ssh'],
      })
      const restrictedOutput = await shell([...restricted.argv])
      expect(restrictedOutput.includes('ok'), restrictedOutput)
      const backend = await ctx.sandbox.describe()
      console.log(`PROBE sandbox-runner ${backend ? `${backend.runner} (${backend.enforcement})` : 'unknown'}`)
    },
    ...process.env.DSH_IMAGE_PATCH && {
      async browserTools() {
        for (let attempt = 0; attempt < 100; attempt++) {
          if (ctx.tools.getAll().some(tool => tool.name === 'mcp__browser__browser_navigate')) return
          await new Promise((resolve) => { setTimeout(resolve, 200) })
        }
        throw new Error('the Playwright MCP tools did not register')
      },
    },
  }
  void (async () => {
    for (const [name, check] of Object.entries(checks)) {
      try {
        await check()
        console.log(`PROBE ${name} ok`)
      } catch (error) {
        console.log(`PROBE ${name} FAIL ${error}`)
      }
    }
    console.log('PROBE finished')
  })()
}
