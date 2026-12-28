/** A source run must load a linked plugin without writing into the directory the link points to. */

import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const repoFile = (path: string): string => fileURLToPath(new URL(`../../../${path}`, import.meta.url))

it('leaves a linked package unchanged', async () => {
  const checkout = await mkdtemp(join(tmpdir(), 'dsh-linked-package-'))
  try {
    await mkdir(join(checkout, 'src'))
    await writeFile(join(checkout, 'package.json'), JSON.stringify({
      name: '@fixture/linked', version: '1.0.0', type: 'module',
      exports: { '.': './src/index.ts', './types': './src/types.ts' },
    }))
    await writeFile(join(checkout, 'src/types.ts'), 'export const loaded: string = \'linked-package-loaded\'\n')
    await writeFile(join(checkout, 'src/index.ts'), `import { loaded } from './types.ts'
export function apply(): void {
  console.log(loaded)
  process.exit(0)
}
`)
    const result = await runLoaderSmoke({
      label: 'linked package',
      tempDirPrefix: 'dsh-linked-package-cwd-',
      binScript: repoFile('apps/cli/src/bin.ts'),
      configPath: 'linked.patch.yml',
      binArgs: ['--profile', 'headless', '--patch', 'linked.patch.yml', 'unused task'],
      tsconfigPath: repoFile('tsconfig.json'),
      mode: 'src',
      env: { DSH_TELEMETRY_DISABLED: '1' },
      prepare: async (cwd) => {
        const scope = join(cwd, '.dsh/profiles/headless/node_modules/@fixture')
        await mkdir(scope, { recursive: true })
        await symlink(checkout, join(scope, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
        await writeFile(join(cwd, 'linked.patch.yml'), '- insert:\n    - id: linked\n      name: "@fixture/linked"\n')
      },
    })
    expect(result.stdout).toContain('linked-package-loaded')
    expect((await readdir(checkout)).sort()).toEqual(['package.json', 'src'])
  } finally {
    await rm(checkout, { recursive: true, force: true })
  }
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
