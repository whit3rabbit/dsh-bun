/** Web presentation of the built-in browser. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-approval/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { selectSiteApproval, SiteApproval } from './SiteApproval.tsx'

/** Services the presentation needs. */
export const inject = ['slots', 'locale', 'uiSession']

/**
 * Show the browser's site requests on the shared approval card.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer',
    // Ahead of the generic question form, which would list the answers as plain options.
    priority: -1,
    select: ({ pendingInteraction }: ComposerChainProps) => selectSiteApproval(pendingInteraction),
    inject: (sessionId: SessionId) => ({
      keyedHooks: {
        questionCard: (key: string) => {
          const pending = ctx.uiSession.pendingInteractions.getSnapshot().get(sessionId)
          return pending?.kind === 'question' && pending.key === key ? pending : undefined
        },
      },
      resolveText: (text: { en: string; [locale: string]: string }) => ctx.locale.resolveText(text),
    }),
  }, SiteApproval))
}
