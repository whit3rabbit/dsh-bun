/** Machine-routable failures of the built-in browser. @module */

import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Every {@link BrowserError} code:
 * - `BROWSER_UNAVAILABLE` — no Chromium browser was found, or it did not start; nothing ran.
 * - `BROWSER_DISCONNECTED` — the browser went away; its tabs are gone and the next call starts a new one.
 * - `NOT_A_URL` — the address is not an absolute HTTP(S) URL.
 * - `CREDENTIALS_FORBIDDEN` — the URL carries a user name or password.
 * - `NEEDS_REQUEST_ACCESS` — the user has not allowed this site; ask for access, then retry.
 * - `ACCESS_DENIED` — the user refused this site, or nobody could be asked.
 * - `LOCAL_ONLY_BLOCKED` — the browser is limited to this computer.
 * - `ORIGIN_BLOCKED` — the site is on the user's block list.
 * - `DSH_ORIGIN_BLOCKED` — the address belongs to the harness itself, which a page may never reach.
 * - `TAB_GONE` — no open tab has this id.
 * - `NAVIGATION_FAILED` — the page did not load.
 * - `REF_STALE` — the element is no longer on the page; read the page again.
 * - `COORDINATE_OUT_OF_BOUNDS` — the point is outside the page area.
 * - `CDP_FAILED` — the browser rejected an operation.
 * - `CDP_TIMEOUT` — the browser did not answer in time; the operation may still take effect.
 * - `JS_EVAL_FAILED` — the page script threw, or its result is not JSON data.
 * - `FILE_UPLOAD_DENIED` — a file is not a regular file inside the working directory; nothing was given to the page.
 * - `IMAGES_UNSUPPORTED` — the Session's model does not accept screenshots; read the page instead.
 */
export const BROWSER_ERROR_CODES = [
  'BROWSER_UNAVAILABLE',
  'BROWSER_DISCONNECTED',
  'NOT_A_URL',
  'CREDENTIALS_FORBIDDEN',
  'NEEDS_REQUEST_ACCESS',
  'ACCESS_DENIED',
  'LOCAL_ONLY_BLOCKED',
  'ORIGIN_BLOCKED',
  'DSH_ORIGIN_BLOCKED',
  'TAB_GONE',
  'NAVIGATION_FAILED',
  'REF_STALE',
  'COORDINATE_OUT_OF_BOUNDS',
  'CDP_FAILED',
  'CDP_TIMEOUT',
  'JS_EVAL_FAILED',
  'FILE_UPLOAD_DENIED',
  'IMAGES_UNSUPPORTED',
] as const

/** One code from {@link BROWSER_ERROR_CODES}. */
export type BrowserErrorCode = typeof BROWSER_ERROR_CODES[number]

/** Built-in browser failure carrying a stable {@link BrowserErrorCode}. */
export class BrowserError extends HarnessError {
  override readonly code: BrowserErrorCode

  /**
   * @param message - what failed and the next safe step.
   * @param code - the failure class consumers route on.
   * @param options - standard `cause` chaining.
   */
  constructor(message: string, code: BrowserErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'BrowserError'
    this.code = code
  }
}
