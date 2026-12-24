/** Typed failures of the Inspector. */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Every machine-routable Inspector failure. */
export const INSPECTOR_ERROR_CODES = [
  'INSPECTOR_INVALID_CONFIG',
  'INSPECTOR_INVALID_SKILL',
  'INSPECTOR_CAPTURE_TIMEOUT',
  'INSPECTOR_PROFILING_FAILED',
  'INSPECTOR_HOST_UNAVAILABLE',
  'INSPECTOR_UNSUPPORTED_ON_BUN',
] as const

/** One Inspector failure code. */
export type InspectorErrorCode = typeof INSPECTOR_ERROR_CODES[number]

/**
 * Typed Inspector failure; `code` is one of {@link INSPECTOR_ERROR_CODES}.
 *
 * - `INSPECTOR_INVALID_CONFIG`: a configuration value violates a documented limit; correct the configuration.
 * - `INSPECTOR_INVALID_SKILL`: the packaged skill file lacks its frontmatter or description; reinstall the package.
 * - `INSPECTOR_CAPTURE_TIMEOUT`: the Worker did not answer a capture request in time; the request may be repeated.
 * - `INSPECTOR_PROFILING_FAILED`: the Host main thread rejected a profiler command; stall capture stops until the
 *   Inspector restarts.
 * - `INSPECTOR_HOST_UNAVAILABLE`: the Worker has no connection to the Host inspector; reconnect DevTools.
 * - `INSPECTOR_UNSUPPORTED_ON_BUN`: the operation needs V8; run the Host on Node for it.
 */
export class InspectorError extends HarnessError {
  override readonly code: InspectorErrorCode

  constructor(message: string, code: InspectorErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'InspectorError'
    this.code = code
  }
}
