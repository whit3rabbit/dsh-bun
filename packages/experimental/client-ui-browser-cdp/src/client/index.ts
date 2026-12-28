/** Web presentation of the built-in browser: its sidebar panel and the approval card for sites. */

import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-client-ui-browser-cdp/remote'
import { mountBrowserUi } from './mount.ts'

export { inject } from './mount.ts'

/**
 * Mount the browser Remote and its interface.
 * @param ctx - browser plugin context.
 * @returns the disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountBrowserUi(ctx, remote)
}
