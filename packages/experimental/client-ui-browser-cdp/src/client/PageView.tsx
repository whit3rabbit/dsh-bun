/** The picture of one tab, which takes the mouse and the keyboard. */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BrowserElementView, BrowserTabView } from '../types.ts'
import css from './BrowserPanel.module.css'
import { elementLabel } from './element-quote.ts'
import { keyMessage, mouseMessage } from './input.ts'
import type {} from './locales.ts'
import { connectPage, type PageConnection } from './page-connection.ts'

/** Lets the user point at an element instead of using the page. */
export interface ElementPicking {
  readonly describe: (at: { readonly x: number; readonly y: number } | null) => Promise<BrowserElementView | undefined>
  /** Called with the picked element, or without one when the user gives up. */
  readonly onEnd: (element?: BrowserElementView) => void
}

/** One shown tab. Mount it with a key of its address, because the connection belongs to it. */
export interface PageViewProps extends PropsLocale<'browserPanel'> {
  readonly tab: BrowserTabView
  readonly address: string
  /** Called when the user presses Cmd/Ctrl+R while the page view has focus. */
  readonly onReload?: () => void
  /** Present while the user picks an element. The page then gets no clicks and no text. */
  readonly picking?: ElementPicking | undefined
}

/** Keys that reach the page while the user picks: they move the focus or the view, and change nothing. */
const MOVING_KEYS = new Set(['Tab', 'PageUp', 'PageDown', 'Shift'])

/** Asks for one element at a time, always for the newest position. */
class Picker {
  private stopped = false
  private asking = false
  private next: { readonly at: Parameters<ElementPicking['describe']>[0] } | undefined

  /** Enter was pressed here, not on the button that started picking. */
  armed = false

  constructor(
    private readonly picking: () => ElementPicking | undefined,
    private readonly onShown: (element: BrowserElementView | undefined) => void,
  ) {}

  show(at: Parameters<ElementPicking['describe']>[0]): void {
    this.next = { at }
    if (!this.asking) void this.ask()
  }

  choose(at: Parameters<ElementPicking['describe']>[0]): void {
    // Asked again, because the page can have moved since the highlight.
    void this.picking()?.describe(at).then((element) => { if (!this.stopped && element !== undefined) this.picking()?.onEnd(element) })
  }

  cancel(): void { this.picking()?.onEnd() }

  stop(): void { this.stopped = true }

  private isStopped(): boolean { return this.stopped }

  private take(): { readonly at: Parameters<ElementPicking['describe']>[0] } | undefined {
    const { next } = this
    this.next = undefined
    return this.stopped ? undefined : next
  }

  private async ask(): Promise<void> {
    this.asking = true
    for (let wanted = this.take(); wanted !== undefined; wanted = this.take()) {
      const element = await this.picking()?.describe(wanted.at)
      if (!this.isStopped()) this.onShown(element)
    }
    this.asking = false
  }
}

/** Where a part of the page is drawn. The picture can be smaller than the page. */
function placeOn(canvas: HTMLCanvasElement | null, box: BrowserElementView['box'], page: Pick<BrowserTabView, 'width' | 'height'>) {
  if (canvas === null) return {}
  const [across, along] = [canvas.clientWidth / page.width, canvas.clientHeight / page.height]
  return {
    left: canvas.offsetLeft + box.x * across, top: canvas.offsetTop + box.y * along,
    width: box.width * across, height: box.height * along,
  }
}

/** Height of the name beside a highlighted element, with some space. */
const LABEL_PIXELS = 24

/** Where the name of a highlighted element goes: outside of it where there is room, so it does not hide a small one. */
function labelSide(canvas: HTMLCanvasElement | null, box: BrowserElementView['box'], page: Pick<BrowserTabView, 'height'>): string {
  const along = (canvas?.clientHeight ?? 0) / page.height
  if ((page.height - box.y - box.height) * along >= LABEL_PIXELS) return 'below'
  return box.y * along >= LABEL_PIXELS ? 'above' : 'inside'
}

/**
 * Show a tab and pass input to it. A hidden text field holds the focus, so input methods and the clipboard work.
 * @param props - shown tab and its socket.
 * @returns the picture.
 */
export function PageView({ tab, address, onReload, picking, t }: PageViewProps): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null)
  const keyboard = useRef<HTMLTextAreaElement>(null)
  const connection = useRef<PageConnection>(undefined)
  const page = useRef(tab)
  const [lost, setLost] = useState(false)
  const [pointed, setPointed] = useState<BrowserElementView>()
  const pick = useRef<Picker>(undefined)
  const latest = useRef(picking)
  const active = picking !== undefined
  useEffect(() => { page.current = tab }, [tab])
  useEffect(() => { latest.current = picking }, [picking])
  useEffect(() => {
    if (!active) return
    const picker = pick.current = new Picker(() => latest.current, setPointed)
    keyboard.current?.focus({ preventScroll: true })
    return () => {
      picker.stop()
      pick.current = undefined
      setPointed(undefined)
    }
  }, [active])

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
    let chose = false
    let frame = 0
    const send = (kind: 'move' | 'down' | 'up' | 'wheel', event: MouseEvent): void => {
      const message = mouseMessage(kind, event, target.getBoundingClientRect(), page.current)
      if (message !== undefined) opened.send(message)
    }
    const moved = (event: MouseEvent): void => {
      move = event
      frame ||= requestAnimationFrame(() => {
        frame = 0
        if (move === undefined) return
        const at = pick.current === undefined ? undefined : mouseMessage('move', move, target.getBoundingClientRect(), page.current)
        if (pick.current === undefined) send('move', move)
        else if (at !== undefined) pick.current.show({ x: at.x, y: at.y })
      })
    }
    const down = (event: MouseEvent): void => {
      event.preventDefault()
      keyboard.current?.focus({ preventScroll: true })
      move = undefined
      chose = pick.current !== undefined
      if (pick.current === undefined) send('down', event)
      else if (event.button === 0) {
        const at = mouseMessage('down', event, target.getBoundingClientRect(), page.current)
        if (at !== undefined) pick.current.choose({ x: at.x, y: at.y })
      }
    }
    const up = (event: MouseEvent): void => {
      move = undefined
      // Picking can end before the button is released, and the page never got the press.
      if (!chose && pick.current === undefined) send('up', event)
      chose = false
    }
    const wheel = (event: WheelEvent): void => {
      event.preventDefault()
      // The highlight would stay where the element was.
      if (pick.current !== undefined) setPointed(undefined)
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
    const picker = pick.current
    if (picker !== undefined) {
      if (command) return
      if (!MOVING_KEYS.has(event.key)) {
        event.preventDefault()
        // On release: a held Enter would go on in the message box, which takes the focus, and send the message.
        if (event.key === 'Enter') {
          if (kind === 'down') picker.armed ||= !event.repeat
          else if (picker.armed) {
            picker.armed = false
            picker.choose(null)
          }
        }
        if (kind === 'down' && event.key === 'Escape') picker.cancel()
        return
      }
      if (kind === 'up') picker.show(null)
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
    if (text !== '' && pick.current === undefined) connection.current?.send({ type: 'text', text })
  }

  return (
    <div className={css.page} data-shortcut-region="terminal">
      <canvas ref={canvas} className={[css.picture, picking === undefined ? '' : css.picking].join(' ')} width={tab.width} height={tab.height} />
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
      {pointed !== undefined && <div className={css.pointed} style={placeOn(canvas.current, pointed.box, tab)}>
        <span className={css.pointedName} data-side={labelSide(canvas.current, pointed.box, tab)}>{elementLabel(pointed)}</span>
      </div>}
      {lost && <div className={css.lost} role="status">{t('lost')}</div>}
    </div>
  )
}
