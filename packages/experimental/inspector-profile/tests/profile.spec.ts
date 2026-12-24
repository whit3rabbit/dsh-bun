/** The optional Developer Tools bundle enables both inspectors without recording Host requests. */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'

describe('Inspector profile bundle', () => {
  it('publishes both inspectors and the Statistics view, with fetch capture turned off by the later layer', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      publishConfig: { access: string }
      dsh: { bundle: { patch: string[] } }
      dependencies: Record<string, string>
    }
    expect(manifest.publishConfig.access).toBe('public')
    expect(manifest.dsh.bundle.patch).toEqual(['./cordis.patch.yml', './cordis.bun.patch.yml'])
    expect(manifest.dependencies).toEqual({
      '@deepseek-ai/dsh-experimental-client-ui-stats': 'workspace:*',
      '@deepseek-ai/dsh-experimental-inspector': 'workspace:*',
      '@deepseek-ai/dsh-client-ui-slot-inspector': 'workspace:*',
      '@deepseek-ai/dsh-experimental-session-inspector': 'workspace:*',
    })
    const [shipped, bun] = manifest.dsh.bundle.patch.map(file => parseEntryYaml(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')))
    expect(bun).toEqual([{ id: 'experimental-inspector', config: { captureFetch: false } }])
    expect(shipped).toEqual([{ insert: [
      {
        id: 'experimental-inspector', name: '@deepseek-ai/dsh-experimental-inspector',
        disabled: false, config: { captureFetch: true },
      },
      { id: 'session-inspector', name: '@deepseek-ai/dsh-experimental-session-inspector' },
      { id: 'client-ui-stats', name: '@deepseek-ai/dsh-experimental-client-ui-stats' },
      { id: 'slot-inspector', name: '@deepseek-ai/dsh-client-ui-slot-inspector' },
    ] }])
  })
})
