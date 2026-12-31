/** The picture of one tab, which takes the mouse and the keyboard. */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BrowserTabView } from '../types.ts'
import css from './BrowserPanel.module.css'
import { keyMessage, mouseMessage } from './input.ts'
import type {} from './locales.ts'
import { connectPage, type PageConnection } from './page-connection.ts'

/** One shown tab. Mount it with a key of its address, because the connection belongs to it. */
export interface PageViewProps extends PropsLocale<'browserPanel'> {
  readonly tab: BrowserTabView
  readonly address: string
  /** Called when the user presses Cmd/Ctrl+R while the page view has focus. */
  readonly onReload?: () => void
}

/**
 * Show a tab and pass input to it. A hidden text field holds the focus, so input methods and the clipboard work.
 * @param props - shown tab and its socket.
 * @returns the picture.
 */
export function PageView({ tab, address, onReload, t }: PageViewProps): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null)
  const keyboard = useRef<HTMLTextAreaElement>(null)
  const connection = useRef<PageConnection>(undefined)
  const page = useRef(tab)
  const [lost, setLost] = useState(false)
  useEffect(() => { page.current = tab }, [tab])

  useEffect(() => {
    const target = canvas.current
    if (target === null) return
    const opened = connection.current = connectPage(address, {
      draw(picture) {
        // Changing the size clears the canvas, so it happens only with a picture to replace it.
        if (target.width !== picture.width) target.width = picture.width
        if (target.height !== picture.height) target.height = picture.height
        const context = target.getContext('2d')
        if (context === null) return false
        context.drawImage(picture, 0, 0)
        return true
      },
      connected(live) { setLost(!live) },
    })
    let move: MouseEvent | undefined
    let frame = 0
    const send = (kind: 'move' | 'down' | 'up' | 'wheel', event: MouseEvent): void => {
      const message = mouseMessage(kind, event, target.getBoundingClientRect(), page.current)
      if (message !== undefined) opened.send(message)
    }
    const moved = (event: MouseEvent): void => {
      move = event
      frame ||= requestAnimationFrame(() => {
        frame = 0
        if (move !== undefined) send('move', move)
      })
    }
    const down = (event: MouseEvent): void => {
      event.preventDefault()
      keyboard.current?.focus({ preventScroll: true })
      move = undefined
      send('down', event)
    }
    const up = (event: MouseEvent): void => {
      move = undefined
      send('up', event)
    }
    const wheel = (event: WheelEvent): void => {
      event.preventDefault()
      send('wheel', event)
    }
    // A drag that leaves the picture still ends here.
    const capture = (event: PointerEvent): void => { target.setPointerCapture(event.pointerId) }
    const menu = (event: MouseEvent): void => { event.preventDefault() }
    target.addEventListener('pointerdown', capture)
    target.addEventListener('mousedown', down)
    target.addEventListener('mouseup', up)
    target.addEventListener('mousemove', moved)
    // React listens for the wheel passively, which cannot keep the panel from scrolling.
    target.addEventListener('wheel', wheel, { passive: false })
    target.addEventListener('contextmenu', menu)
    return () => {
      cancelAnimationFrame(frame)
      target.removeEventListener('pointerdown', capture)
      target.removeEventListener('mousedown', down)
      target.removeEventListener('mouseup', up)
      target.removeEventListener('mousemove', moved)
      target.removeEventListener('wheel', wheel)
      target.removeEventListener('contextmenu', menu)
      opened.close()
    }
  }, [address])

  const key = (kind: 'down' | 'up', event: KeyboardEvent): void => {
    const command = (event.ctrlKey || event.metaKey) && !event.altKey
    const lower = event.key.toLowerCase()
    // Reload the agent's tab instead of reloading the entire application.
    if (command && !event.shiftKey && lower === 'r') {
      event.preventDefault()
      if (kind === 'down') onReload?.()
      return
    }
    const message = keyMessage(kind, event)
    if (message === undefined) return
    const remoteEditing = command && (lower === 'a' || lower === 'z' || lower === 'y')
    // Keep remote editing shortcuts inside the page, while other combinations keep their meaning in this window.
    if ((!event.ctrlKey && !event.metaKey) || remoteEditing) event.preventDefault()
    connection.current?.send(message)
  }
  const insert = (field: HTMLTextAreaElement): void => {
    const text = field.value
    field.value = ''
    if (text !== '') connection.current?.send({ type: 'text', text })
  }

  return (
    <div className={css.page} data-shortcut-region="terminal">
      <canvas ref={canvas} className={css.picture} width={tab.width} height={tab.height} />
      <textarea
        ref={keyboard}
        className={css.keyboard}
        aria-label={t('page', { title: tab.title === '' ? tab.url : tab.title })}
        autoCapitalize="off"
        autoComplete="off"
        spellCheck={false}
        onKeyDown={(event) => { key('down', event.nativeEvent) }}
        onKeyUp={(event) => { key('up', event.nativeEvent) }}
        onInput={(event) => { if (!event.nativeEvent.isComposing) insert(event.currentTarget) }}
        onCompositionEnd={(event) => { insert(event.currentTarget) }}
      />
      {lost && <div className={css.lost} role="status">{t('lost')}</div>}
    </div>
  )
}
