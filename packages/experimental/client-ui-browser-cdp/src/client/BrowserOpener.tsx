/** A displayed Session's header watches its browser and opens the panel when the agent starts one. */

import { useEffect, type ReactNode } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

/** The plugin owns tab placement; the component only ties the watch to the displayed Session. */
export interface BrowserOpenerInjected {
  /** @returns the release of this Session's watch. */
  readonly watchBrowser: () => () => void
}

/**
 * Watch the browser while the Session header is displayed, so its sidebar accepts the new tab.
 * @param props - Session header lifetime and the watch.
 * @returns nothing; the effect is the whole component.
 */
export function BrowserOpener({ watchBrowser }: PropsRuntime<'conversation.session.header.actions'> & BrowserOpenerInjected): ReactNode {
  useEffect(() => watchBrowser(), [watchBrowser])
  return null
}
