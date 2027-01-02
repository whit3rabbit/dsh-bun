import { readFileSync } from 'node:fs'
import { defineConfig } from 'tsdown'
import { EXEC_HOST_CAPABILITIES, EXEC_HOST_PROTOCOL_VERSION } from './src/protocol.ts'

const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')) as { version: string }
/** Node versions that run the daemon on a remote machine. Upstream's root manifest states them; this fork's requires Bun. */
const nodeRange = '^24.22.3 || >=26.13.1'
const daemonBanner = `// dsh-exec-host-daemon ${JSON.stringify({ version, protocol: EXEC_HOST_PROTOCOL_VERSION, capabilities: EXEC_HOST_CAPABILITIES, node: nodeRange })}`

const shared = { outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024', fixedExtension: false, dts: false, clean: false } as const

export default defineConfig([
  { ...shared, entry: { index: 'lib/types/index.js' } },
  // The daemon is copied alone to the remote machine, so it bundles every dependency.
  { ...shared, entry: { daemon: 'lib/types/daemon-entry.js' }, deps: { alwaysBundle: [/.*/] }, codeSplitting: false, outputOptions: { banner: daemonBanner } },
])
