/** Sidebar tab title of the built-in browser. */

import type { ReactNode } from 'react'
import { IconGlobeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './BrowserPanel.module.css'

/**
 * Render the browser icon and the tab's name.
 * @param props - sidebar tab.
 * @returns the title.
 */
export function BrowserTitle({ useTabInfo }: PropsRuntime<'sidebar.right.pane.tab.title'>): ReactNode {
  const { tab } = useTabInfo()
  return <><IconGlobeOutlineRegular className={css.titleIcon} />{tab.title}</>
}
