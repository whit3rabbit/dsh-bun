/** Cuts a check's log down to the part that shows why it failed. */

import type { ForgeCheckLog } from './types.ts'

/** Most lines of a log an excerpt keeps. */
const MAX_LINES = 150

/** Most characters an excerpt keeps. */
const MAX_CHARS = 12_000

/** Most characters of one line an excerpt keeps, so one minified line does not fill it. */
const MAX_LINE_CHARS = 1_000

/** Terminal control sequences: colors, cursor movement, and line erasure. */
const CONTROL_SEQUENCE = /\u001B\[[0-9;?]*[A-Za-z]/g

/** The time a host puts before each line, followed on GitLab by the stream's number and kind. */
const TIMESTAMP = /^\uFEFF?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z (?:\d{2}[OE][ +])?/

/** How GitHub Actions marks the line on which a step failed. */
const FAILED_STEP = '##[error]'

/**
 * Keep the end of a log, without timestamps and terminal control sequences. A GitHub Actions log goes on with cleanup
 * steps after the failure, so there the excerpt ends at the last line marked as an error.
 * @param log - complete log as the host returned it.
 * @returns the excerpt, and whether it leaves out any line or part of a line.
 */
export function checkLogExcerpt(log: string): ForgeCheckLog {
  const lines = log.split('\n')
  while (lines.length > 0 && lines.at(-1)?.trim() === '') lines.pop()
  const failed = lines.findLastIndex(line => line.includes(FAILED_STEP))
  const end = failed === -1 ? lines.length : failed + 1
  const kept: string[] = []
  let chars = 0
  let clipped = false
  let start = end
  while (start > 0 && kept.length < MAX_LINES) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- `start` is a positive index within `lines`.
    const line = plain(lines[start - 1]!)
    const text = line.length > MAX_LINE_CHARS ? line.slice(0, MAX_LINE_CHARS) : line
    if (chars + text.length + 1 > MAX_CHARS) break
    clipped ||= text.length < line.length
    chars += text.length + 1
    kept.push(text)
    start--
  }
  return { text: kept.reverse().join('\n'), truncated: clipped || start > 0 || end < lines.length }
}

/** One line as a terminal would leave it: a carriage return starts the line again. */
function plain(line: string): string {
  const drawn = line.endsWith('\r') ? line.slice(0, -1) : line
  return drawn.slice(drawn.lastIndexOf('\r') + 1).replace(CONTROL_SEQUENCE, '').replace(TIMESTAMP, '')
}
