/** Frames that arrive as RGBA bytes in Remote replies, drawn on a canvas without Desktop shared textures. */
import type { FrameChannelCloseCause, FrameConnectionId, FrameForwardingViewport, FrameRxId } from '@deepseek-ai/dsh-frame-forwarding/types'
import type { FrameContentView, FrameContentWindow, FrameMountOptions, FrameRxEvent } from '@deepseek-ai/dsh-frame-forwarding/client'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import type { OfficeFrameReceiver } from './frame-forwarding.ts'

/** Pixels of one frame: exactly `width * height * 4` straight-alpha RGBA bytes. */
export interface PixelFrame {
  readonly width: number
  readonly height: number
  readonly rgba: Uint8Array
}

/** The viewport generation and document rectangle that a painted frame answers. */
export interface PixelFrameTarget {
  readonly generation: number
  readonly window: FrameContentWindow
}

/** Reads the current slideshow frame. Its `rgba` is empty when the pixels have not changed; undefined ends the stream. */
export type PixelFrameSource = (force: boolean) => Promise<PixelFrame | undefined>

interface Mount {
  readonly element: HTMLElement
  readonly canvas: HTMLCanvasElement
  visible: boolean
  intersecting: boolean
  view: FrameContentView | undefined
  window: FrameContentWindow | undefined
  submitted: FrameContentWindow | undefined
  /** Whether this mount published a viewport; the session waits for one of its own. */
  measured: boolean
  /** Whether the canvas has shown a frame. */
  drawn: boolean
  dispose(): void
}

/** Every pixel view has one producer, the document's engine behind the Remote. */
const CONNECTION: FrameConnectionId = brandNumber<FrameConnectionId>(1)

function sameWindow(left: FrameContentWindow | undefined, right: FrameContentWindow): boolean {
  return left !== undefined && left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height
}

/**
 * One document's pixel view. It follows the mounted element's size and visibility as a frame-forwarding receive channel
 * does, but acknowledges every viewport itself, because each Remote paint names its own window and size.
 */
export class PixelFrameReceiver implements OfficeFrameReceiver {
  private readonly listeners = new Set<(event: FrameRxEvent) => void>()
  private readonly end = Promise.withResolvers<FrameChannelCloseCause>()
  /** Settles with `closed` after {@link close}. */
  readonly closed: Promise<FrameChannelCloseCause> = this.end.promise
  private current: FrameForwardingViewport | undefined
  private mounted: Mount | undefined
  private ended = false
  private submittedGeneration: number | undefined
  private failure: ((error: Error) => void) | undefined
  private streaming: { readonly stop: AbortController; readonly done: Promise<void> } | undefined

  /**
   * @param rx - Host-issued identity of this view.
   * @param frameRate - Slideshow frames to request per second at most.
   */
  constructor(readonly rx: FrameRxId, private readonly frameRate: number) {}

  /** The engine behind the Remote; it stays connected until the view closes. */
  get connectionId(): FrameConnectionId { return CONNECTION }

  /** Latest viewport of the mounted element; its version is the generation a paint answers. */
  get viewport(): FrameForwardingViewport | undefined { return this.current }

  /** Document rectangle of the frame on the canvas, or undefined without one and during a slideshow. */
  get submittedWindow(): FrameContentWindow | undefined { return this.mounted?.submitted }

  /**
   * Update the explicit visibility of the mounted view.
   * @param visible - Whether the user can see the view.
   */
  setVisible(visible: boolean): void {
    const mount = this.requireMount()
    if (mount.visible === visible) return
    mount.visible = visible
    this.measure()
  }

  /**
   * Move the drawn frame to the latest document position and scale.
   * @param view - Document origin and CSS pixels per unit; undefined fills the element.
   */
  setContentView(view: FrameContentView | undefined): void {
    const mount = this.requireMount()
    mount.view = view
    this.place(mount)
  }

  /**
   * Start a new generation for a document rectangle.
   * @param window - Rectangle that the next paint covers.
   * @returns The viewport to use as paint generation; the current one when the rectangle has not changed.
   */
  setContentWindow(window: FrameContentWindow): Promise<FrameForwardingViewport> {
    const mount = this.requireMount()
    const changed = !sameWindow(mount.window, window)
    mount.window = { ...window }
    this.measure(changed)
    return Promise.resolve(this.current as FrameForwardingViewport)
  }

  /**
   * Resolve at once: the Host needs no viewport before a paint.
   * @returns The engine connection; rejects after {@link close}.
   */
  ready(): Promise<FrameConnectionId> {
    return this.ended ? Promise.reject(new Error('Office pixel view closed.')) : Promise.resolve(CONNECTION)
  }

  /**
   * Draw one painted window. Frames that arrive without a mount or behind a newer one are dropped.
   * @param frame - Pixels of the window.
   * @param target - What the frame answers.
   */
  present(frame: PixelFrame, target: PixelFrameTarget): void {
    if (this.submittedGeneration !== undefined && target.generation < this.submittedGeneration) return
    this.draw(frame, target.generation, target.window)
  }

  /**
   * Start or stop pulling slideshow frames, one request at a time.
   * @param enabled - Whether frames are wanted.
   * @param read - Reads the current frame.
   * @returns Completion once pulling started, or once the last request settled after a stop.
   */
  async stream(enabled: boolean, read: PixelFrameSource): Promise<void> {
    const previous = this.streaming
    this.streaming = undefined
    previous?.stop.abort()
    await previous?.done
    if (!enabled || this.ended) return
    const stop = new AbortController()
    this.streaming = { stop, done: this.pull(read, stop.signal) }
  }

  private async pull(read: PixelFrameSource, signal: AbortSignal): Promise<void> {
    try {
      while (!signal.aborted) {
        const started = performance.now(), { mounted, current } = this
        if (current?.visible === true && mounted !== undefined) {
          const frame = await read(!mounted.drawn)
          if (frame === undefined) return
          // A stopped slideshow has already removed the mount, so its last frame is dropped.
          if (frame.rgba.byteLength !== 0) this.draw(frame, current.version, undefined)
        }
        await this.pause(started + 1000 / this.frameRate - performance.now(), signal)
      }
    } catch (error) {
      if (!signal.aborted) this.emit({ kind: 'error', connectionId: CONNECTION, source: 'producer',
        error: error instanceof Error ? error.message : String(error) })
    }
  }

  private pause(milliseconds: number, signal: AbortSignal): Promise<void> {
    if (milliseconds <= 0 || signal.aborted) return Promise.resolve()
    return new Promise((resolve) => {
      const finish = (): void => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve() }
      const timer = setTimeout(finish, milliseconds)
      signal.addEventListener('abort', finish, { once: true })
    })
  }

  /**
   * Display this view in a canvas behind the element's children.
   * @param element - Positioned container.
   * @param failure - Receives a failure to create the canvas or to draw a frame, after the mount has ended.
   * @param options - Initial visibility; visible by default.
   * @returns Idempotent unmount.
   */
  mount(element: HTMLElement, failure: (error: Error) => void, options?: FrameMountOptions): () => void {
    if (this.ended) throw new Error('Office pixel view closed.')
    if (this.mounted !== undefined) throw new Error('Office pixel view already has a mount.')
    const document = element.ownerDocument, view = document.defaultView as Window
    const canvas = document.createElement('canvas')
    const container = document.createElement('div')
    Object.assign(canvas.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', transformOrigin: '0 0' })
    Object.assign(container.style, { position: 'absolute', inset: '0', overflow: 'hidden', borderRadius: 'inherit', pointerEvents: 'none', zIndex: '-1' })
    container.setAttribute('aria-hidden', 'true')
    container.append(canvas)
    const isolation = element.style.isolation
    let scheduled: number | undefined
    const schedule = (): void => {
      scheduled ??= view.requestAnimationFrame(() => { scheduled = undefined; this.measure() })
    }
    // A hidden document may suspend animation frames, and the view must still stop painting.
    const visibilityChanged = (): void => { if (document.visibilityState === 'hidden') this.measure(); else schedule() }
    const resize = new ResizeObserver(schedule)
    const intersection = new IntersectionObserver((entries) => {
      mount.intersecting = entries.at(-1)?.isIntersecting ?? mount.intersecting
      schedule()
    })
    const mount: Mount = { element, canvas, visible: options?.visible ?? true, intersecting: false, view: undefined, window: undefined,
      submitted: undefined, measured: false, drawn: false, dispose: () => {
        if (scheduled !== undefined) view.cancelAnimationFrame(scheduled)
        resize.disconnect()
        intersection.disconnect()
        document.removeEventListener('visibilitychange', visibilityChanged)
        view.removeEventListener('resize', schedule)
        element.style.isolation = isolation
        container.remove()
      } }
    element.style.isolation = 'isolate'
    element.prepend(container)
    this.mounted = mount
    this.failure = failure
    resize.observe(element)
    intersection.observe(element)
    document.addEventListener('visibilitychange', visibilityChanged)
    view.addEventListener('resize', schedule)
    schedule()
    return () => { if (this.mounted === mount) this.unmount() }
  }

  private unmount(): void {
    const mount = this.mounted
    if (mount === undefined) return
    this.mounted = undefined
    this.failure = undefined
    mount.dispose()
    if (this.submittedGeneration !== undefined) {
      this.submittedGeneration = undefined
      this.emit({ kind: 'content', submittedGeneration: undefined })
    }
    if (this.current?.visible === true) this.publish({ ...this.current, visible: false })
  }

  /**
   * Observe viewport, content, and failure events. Subscription first replays the connection, viewport, and content.
   * @param listener - Receives each event; its exceptions are contained.
   * @returns Idempotent disposer.
   */
  onEvent(listener: (event: FrameRxEvent) => void): () => void {
    if (this.ended) return () => {}
    const subscription = (event: FrameRxEvent): void => { listener(event) }
    this.listeners.add(subscription)
    this.notify(subscription, { kind: 'state', channel: { state: 'connected', connectionId: CONNECTION } })
    if (this.current !== undefined) this.notify(subscription, { kind: 'viewport', viewport: this.current })
    this.notify(subscription, { kind: 'content', submittedGeneration: this.submittedGeneration })
    return () => { this.listeners.delete(subscription) }
  }

  /**
   * Remove the canvas and stop pulling frames.
   * @returns Completion after the last frame request settled.
   */
  async close(): Promise<void> {
    if (!this.ended) {
      this.unmount()
      this.ended = true
      this.emit({ kind: 'state', channel: { state: 'closed', cause: 'closed', reason: 'Office pixel view closed.' } })
      this.listeners.clear()
      this.end.resolve('closed')
    }
    this.streaming?.stop.abort()
    await this.streaming?.done
  }

  private requireMount(): Mount {
    if (this.mounted === undefined) throw new Error('Office pixel frames require mount.')
    return this.mounted
  }

  /** Publish a new viewport version when the element's size, density, or visibility changed, or when forced. */
  private measure(force = false): void {
    const mount = this.mounted
    if (mount === undefined) return
    const { element } = mount, view = element.ownerDocument.defaultView as Window
    const rect = element.getBoundingClientRect(), deviceScaleFactor = view.devicePixelRatio
    const next = { width: Math.max(1, Math.round(rect.width * deviceScaleFactor)),
      height: Math.max(1, Math.round(rect.height * deviceScaleFactor)), deviceScaleFactor,
      visible: mount.visible && mount.intersecting && element.isConnected
        && element.ownerDocument.visibilityState === 'visible' && rect.width > 0 && rect.height > 0 }
    const { current } = this
    if (!force && mount.measured && current !== undefined && current.width === next.width && current.height === next.height
      && current.deviceScaleFactor === next.deviceScaleFactor && current.visible === next.visible) return
    mount.measured = true
    this.publish(next)
  }

  private publish(viewport: Omit<FrameForwardingViewport, 'version'>): void {
    const { width, height, deviceScaleFactor, visible } = viewport
    this.current = { width, height, deviceScaleFactor, visible, version: (this.current?.version ?? 0) + 1 }
    this.emit({ kind: 'viewport', viewport: this.current })
  }

  private draw({ width, height, rgba }: PixelFrame, generation: number, window: FrameContentWindow | undefined): void {
    const mount = this.mounted
    if (mount === undefined) return
    const { canvas } = mount
    try {
      const context = canvas.getContext('2d')
      if (context === null) throw new Error('This browser provides no 2D canvas.')
      const image = context.createImageData(width, height)
      image.data.set(rgba)
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      context.putImageData(image, 0, 0)
    } catch (error) {
      const { failure } = this
      this.unmount()
      failure?.(error instanceof Error ? error : new Error(String(error)))
      return
    }
    mount.submitted = window === undefined ? undefined : { x: window.x, y: window.y, width: window.width, height: window.height }
    this.place(mount)
    if (!mount.drawn) {
      mount.drawn = true
      // The slideshow waits for this event of its first video image.
      canvas.dispatchEvent(new Event('loadeddata'))
    }
    this.submittedGeneration = generation
    this.emit({ kind: 'content', submittedGeneration: generation })
  }

  private place({ canvas, view, submitted }: Mount): void {
    const { style } = canvas
    if (view === undefined || submitted === undefined) {
      style.width = '100%'
      style.height = '100%'
      style.transform = ''
      return
    }
    style.width = `${submitted.width * view.scale}px`
    style.height = `${submitted.height * view.scale}px`
    style.transform = `translate(${(submitted.x - view.x) * view.scale}px, ${(submitted.y - view.y) * view.scale}px)`
  }

  private emit(event: FrameRxEvent): void {
    for (const listener of [...this.listeners]) this.notify(listener, event)
  }

  private notify(listener: (event: FrameRxEvent) => void, event: FrameRxEvent): void {
    if (!this.listeners.has(listener)) return
    try { listener(event) } catch (error) { console.error('Office frame event listener failed', error) }
  }
}
