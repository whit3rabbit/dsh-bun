import type { UserConfig } from 'tsdown'
import { clientBundle } from '../tsdown.client.ts'

/** The browser entry exports its registry by name and as the plugin default, so consumers read `default` from the module. */
export default (options: Parameters<ReturnType<typeof clientBundle>>[0]): UserConfig[] =>
  clientBundle(import.meta.dirname, ['lib/types/index.js'])(options).map(config => config.name?.endsWith('/client') === true
    ? { ...config, outputOptions: { ...config.outputOptions, exports: 'named' } }
    : config)
