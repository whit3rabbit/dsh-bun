import basePatchYml from '../../../../packages/bundle/base/cordis.patch.yml' with { type: 'text' }
import basePrivacyPatchYml from '../../../../packages/bundle/base/cordis.privacy.patch.yml' with { type: 'text' }
import webAppPatchYml from '../../../../packages/bundle/web-app/cordis.patch.yml' with { type: 'text' }
import webAppBunPatchYml from '../../../../packages/bundle/web-app/cordis.bun.patch.yml' with { type: 'text' }
import webAppCuaPatchYml from '../../../../packages/bundle/web-app/cua.patch.yml' with { type: 'text' }
import webAppPrivacyPatchYml from '../../../../packages/bundle/web-app/cordis.privacy.patch.yml' with { type: 'text' }
import standardPatchYml from '../../../../packages/bundle/web-app/presets/standard.patch.yml' with { type: 'text' }
import chatPatchYml from '../../../../packages/bundle/web-app/presets/chat.patch.yml' with { type: 'text' }
import ptcPatchYml from '../../../../packages/bundle/web-app/presets/ptc.patch.yml' with { type: 'text' }
import minimalPatchYml from '../../../../packages/bundle/web-app/presets/minimal.patch.yml' with { type: 'text' }
import cordisPatchYml from '../../../../packages/bundle/web-app/presets/cordis.patch.yml' with { type: 'text' }
import baseManifest from '../../../../packages/bundle/base/package.json' with { type: 'json' }
import webAppManifest from '../../../../packages/bundle/web-app/package.json' with { type: 'json' }
import headlessManifest from '../../../../packages/bundle/headless/package.json' with { type: 'json' }
import headlessPatchYml from '../../../../packages/bundle/headless/cordis.patch.yml' with { type: 'text' }
import type { DshBundleManifest, PluginLocalizedMeta } from '@deepseek-ai/dsh-package-manifest'
import { EMBEDDED_OPTIONAL_BUNDLES } from './optional-bundles.generated.ts'

export interface BuiltinBundleDef {
  manifest: {
    name: string
    version: string
    dsh?: {
      bundle?: DshBundleManifest
    }
  }
  patches: { file: string; content: string }[]
  /** Display text for a bundle the plugin list offers: its locale files are not beside the executable. */
  meta?: PluginLocalizedMeta
}

export const BUILTIN_BUNDLES: Record<string, BuiltinBundleDef> = {
  '@deepseek-ai/dsh-base': {
    manifest: {
      name: '@deepseek-ai/dsh-base',
      version: baseManifest.version,
      dsh: {
        bundle: {
          patch: [
            './cordis.patch.yml',
            './cordis.privacy.patch.yml',
          ],
        },
      },
    },
    patches: [
      { file: 'packages/bundle/base/cordis.patch.yml', content: basePatchYml },
      { file: 'packages/bundle/base/cordis.privacy.patch.yml', content: basePrivacyPatchYml },
    ],
  },
  '@deepseek-ai/dsh-web-app': {
    manifest: {
      name: '@deepseek-ai/dsh-web-app',
      version: webAppManifest.version,
      dsh: {
        bundle: {
          patch: [
            './cordis.patch.yml',
            './cua.patch.yml',
            './presets/standard.patch.yml',
            './presets/chat.patch.yml',
            './presets/ptc.patch.yml',
            './presets/minimal.patch.yml',
            './presets/cordis.patch.yml',
            './cordis.bun.patch.yml',
            './cordis.privacy.patch.yml',
          ],
        },
      },
    },
    patches: [
      { file: 'packages/bundle/web-app/cordis.patch.yml', content: webAppPatchYml },
      { file: 'packages/bundle/web-app/cua.patch.yml', content: webAppCuaPatchYml },
      { file: 'packages/bundle/web-app/presets/standard.patch.yml', content: standardPatchYml },
      { file: 'packages/bundle/web-app/presets/chat.patch.yml', content: chatPatchYml },
      { file: 'packages/bundle/web-app/presets/ptc.patch.yml', content: ptcPatchYml },
      { file: 'packages/bundle/web-app/presets/minimal.patch.yml', content: minimalPatchYml },
      { file: 'packages/bundle/web-app/presets/cordis.patch.yml', content: cordisPatchYml },
      { file: 'packages/bundle/web-app/cordis.bun.patch.yml', content: webAppBunPatchYml },
      { file: 'packages/bundle/web-app/cordis.privacy.patch.yml', content: webAppPrivacyPatchYml },
    ],
  },
  '@deepseek-ai/dsh-headless': {
    manifest: {
      name: '@deepseek-ai/dsh-headless',
      version: headlessManifest.version,
      dsh: {
        bundle: {
          patch: './cordis.patch.yml',
        },
      },
    },
    patches: [
      { file: 'packages/bundle/headless/cordis.patch.yml', content: headlessPatchYml },
    ],
  },
  // Off until someone enables them. The executable has no other source for these packages, so it embeds them.
  ...Object.fromEntries(Object.entries(EMBEDDED_OPTIONAL_BUNDLES).map(([name, { bundle, patches, meta }]) =>
    [name, { manifest: { name, version: baseManifest.version, dsh: { bundle } }, patches, meta }])),
}
