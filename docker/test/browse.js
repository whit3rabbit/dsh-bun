// Opens a page through the image's Playwright MCP server, started with the arguments in browser.patch.yml.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'

const { command, args, cwd } = Bun.YAML.parse(readFileSync('/etc/dsh/browser.patch.yml', 'utf8'))[0].insert[0].config
const page = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('<h1>docker-browser-ok</h1>', { headers: { 'content-type': 'text/html' } }) })
const server = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'inherit'] })
const send = (message) => { server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`) }
const timer = setTimeout(() => { console.error('The browser did not answer'); process.exit(1) }, 40_000)

let buffer = ''
server.stdout.on('data', (data) => {
  buffer += data
  const lines = buffer.split('\n')
  buffer = lines.pop()
  for (const line of lines.filter(Boolean)) {
    const { id, result, error } = JSON.parse(line)
    if (id === 1) {
      send({ method: 'notifications/initialized' })
      send({ id: 2, method: 'tools/call', params: { name: 'browser_navigate', arguments: { url: page.url.href } } })
    } else if (id === 2) {
      send({ id: 3, method: 'tools/call', params: { name: 'browser_snapshot', arguments: {} } })
    } else if (id === 3) {
      const text = JSON.stringify(result ?? error)
      clearTimeout(timer)
      server.kill()
      console.log(text.includes('docker-browser-ok') ? 'browser ok' : `browser FAIL ${text}`)
      process.exit(text.includes('docker-browser-ok') ? 0 : 1)
    }
  }
})
send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } })
