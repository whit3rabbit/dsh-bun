/**
 * Second attempts for workbooks on macOS. The engine reads worksheets on worker threads while its main thread waits
 * for the next macOS event, and can miss the event that ends the wait (seen with engine 0.2.4). The process then
 * sleeps until its deadline. A new process has not repeated the wait, and an attempt shares no state with the next.
 */
import type { EditorDocument } from '@deepseek-ai/libreoffice-kit/editor'

/**
 * Convert a workbook, starting over when the first attempt takes longer than `stallMs`. A converter runs one
 * conversion at a time, so the first attempt ends before the second starts. The second has the converter's full deadline.
 * @param stallMs - milliseconds before the first attempt is stopped.
 * @param signal - caller cancellation, which ends either attempt without another one.
 * @param convert - one attempt; it must stop its engine process and remove its output when its signal aborts.
 * @returns the result of the attempt that finished.
 */
export async function convertWorkbook<T>(
  stallMs: number, signal: AbortSignal, convert: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const stalled = AbortSignal.timeout(stallMs)
  try {
    return await convert(AbortSignal.any([signal, stalled]))
  } catch (error) {
    if (signal.aborted || !stalled.aborted) throw error
  }
  return convert(signal)
}

/**
 * Open a workbook, starting a second attempt beside the first after `stallMs`. The first one continues, so a large
 * workbook keeps its progress. A caller's deadline must allow `stallMs` more than one attempt needs.
 * @param stallMs - milliseconds before the second attempt starts.
 * @param signal - caller cancellation; it keeps applying to the returned document.
 * @param open - one attempt; the number is 0 for the first and 1 for the second.
 * @returns the document that opened first, after the other attempt has ended.
 * @throws the first attempt's error when no attempt opens the workbook.
 */
export async function openWorkbook(
  stallMs: number, signal: AbortSignal | undefined, open: (signal: AbortSignal, attempt: number) => Promise<EditorDocument>,
): Promise<EditorDocument> {
  const start = (attempt: number): { readonly stop: AbortController; readonly opening: Promise<EditorDocument> } => {
    const stop = new AbortController()
    return { stop, opening: open(signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal]), attempt) }
  }
  const first = start(0)
  const stalled = Promise.withResolvers<boolean>()
  const timer = setTimeout(() => { stalled.resolve(true) }, stallMs)
  const settled = first.opening.then(() => false, () => false)
  const slow = await Promise.race([settled, stalled.promise])
  clearTimeout(timer)
  if (!slow || signal?.aborted === true) return first.opening

  const attempts = [first, start(1)]
  try {
    const { document, winner } = await Promise.any(attempts.map(async attempt => ({ document: await attempt.opening, winner: attempt })))
    for (const attempt of attempts) {
      if (attempt === winner) continue
      attempt.stop.abort()
      // The other attempt can still open in the same moment; its document has no other owner.
      await attempt.opening.then(late => late.close(), () => {})
    }
    return document
  } catch (error) {
    throw error instanceof AggregateError ? error.errors[0] : error
  }
}
