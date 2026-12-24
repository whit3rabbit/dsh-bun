/** Opens the CDP endpoint that Bun offers in place of a main-thread `node:inspector` session. */

import * as inspector from 'node:inspector'
import { isLoopbackInspectorUrl } from '../../shared/bridge/control-codec.ts'
import { InspectorError } from '../../shared/error.ts'

/** Bun inspector endpoint the Worker connects to. */
export interface BunHostInspector {
  readonly url: string
  /** Close the endpoint, unless something else had opened it before. */
  readonly close: () => void
}

/**
 * Open Bun's inspector on a loopback port the operating system selects. On Bun, `node:inspector` sessions lack the
 * `Runtime` domain, and only this endpoint evaluates expressions.
 * @returns The endpoint, or `undefined` on Node, where the Worker attaches directly.
 * @throws InspectorError when an inspector that is already open listens beyond this computer, or Bun reports no address.
 */
export function openBunHostInspector(): BunHostInspector | undefined {
  if (!('bun' in process.versions)) return undefined
  const existing = inspector.url()
  if (existing === undefined) inspector.open(0, '127.0.0.1')
  const url = existing ?? inspector.url()
  const close = (): void => { if (existing === undefined) inspector.close() }
  if (url === undefined || !isLoopbackInspectorUrl(url)) {
    close()
    throw new InspectorError('inspector: the Bun inspector must listen on a loopback address', 'INSPECTOR_HOST_UNAVAILABLE')
  }
  return { url, close }
}
