import basePatchYml from '../../../../packages/bundle/base/cordis.patch.yml' with { type: 'text' }
import basePrivacyPatchYml from '../../../../packages/bundle/base/cordis.privacy.patch.yml' with { type: 'text' }
import webAppPatchYml from '../../../../packages/bundle/web-app/cordis.patch.yml' with { type: 'text' }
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
import pluginMarketManifest from '../../../../packages/experimental/plugin-market-bundle/package.json' with { type: 'json' }
import pluginMarketPatchYml from '../../../../packages/experimental/plugin-market-bundle/cordis.patch.yml' with { type: 'text' }
import pluginMarketPrivacyPatchYml from '../../../../packages/experimental/plugin-market-bundle/cordis.privacy.patch.yml' with { type: 'text' }
import pluginMarketDe from '../../../../packages/experimental/plugin-market-bundle/locale/de.json' with { type: 'json' }
import pluginMarketEn from '../../../../packages/experimental/plugin-market-bundle/locale/en.json' with { type: 'json' }
import pluginMarketEs from '../../../../packages/experimental/plugin-market-bundle/locale/es.json' with { type: 'json' }
import pluginMarketFr from '../../../../packages/experimental/plugin-market-bundle/locale/fr.json' with { type: 'json' }
import pluginMarketJa from '../../../../packages/experimental/plugin-market-bundle/locale/ja.json' with { type: 'json' }
import pluginMarketPt from '../../../../packages/experimental/plugin-market-bundle/locale/pt.json' with { type: 'json' }
import pluginMarketRu from '../../../../packages/experimental/plugin-market-bundle/locale/ru.json' with { type: 'json' }
import pluginMarketZh from '../../../../packages/experimental/plugin-market-bundle/locale/zh.json' with { type: 'json' }
import type { PluginLocalizedMeta } from '@deepseek-ai/dsh-package-manifest'

export interface BuiltinBundleDef {
  manifest: {
    name: string
    version: string
    dsh?: {
      bundle?: {
        patch: string | string[]
      }
    }
  }
  patches: { file: string; content: string }[]
  /** Display text for a bundle the plugin list offers: its locale files are not beside the executable. */
  meta?: PluginLocalizedMeta
}

const pluginMarketLocales = {
  de: pluginMarketDe.meta,
  en: pluginMarketEn.meta,
  es: pluginMarketEs.meta,
  fr: pluginMarketFr.meta,
  ja: pluginMarketJa.meta,
  pt: pluginMarketPt.meta,
  ru: pluginMarketRu.meta,
  zh: pluginMarketZh.meta,
}

/** One display field of the plugin index bundle in every language it is translated to. */
function pluginMarketText(field: 'title' | 'description'): { en: string } {
  const text = { en: pluginMarketEn.meta[field] }
  for (const [locale, meta] of Object.entries(pluginMarketLocales)) Object.assign(text, { [locale]: meta[field] })
  return text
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
  // Optional and off until someone enables it. Embedding it lets a person use their own plugin index without
  // first downloading that feature from the public registry.
  '@deepseek-ai/dsh-experimental-plugin-market-bundle': {
    manifest: {
      name: '@deepseek-ai/dsh-experimental-plugin-market-bundle',
      version: pluginMarketManifest.version,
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
      { file: 'packages/experimental/plugin-market-bundle/cordis.patch.yml', content: pluginMarketPatchYml },
      { file: 'packages/experimental/plugin-market-bundle/cordis.privacy.patch.yml', content: pluginMarketPrivacyPatchYml },
    ],
    meta: { title: pluginMarketText('title'), description: pluginMarketText('description') },
  },
}
