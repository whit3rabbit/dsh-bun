/** Copies of the files an agent gives to pages. @module */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PROFILE_PREFIX } from './launch.ts'

/**
 * Private copies that live as long as their browser. A page reads a chosen file only when it needs it, so the copy keeps
 * later changes in the workspace, such as a link put in the file's place, away from the page.
 */
export class UploadCopies {
  private directory: Promise<string> | undefined
  private count = 0

  /** @param root - directory for throwaway profiles, whose cleanup after a crash covers these copies too. */
  constructor(private readonly root: string) {}

  /**
   * Keep a copy under the file's own name, which the page sees.
   * @param name - file name without directories.
   * @param bytes - content.
   * @returns path of the copy.
   */
  async add(name: string, bytes: Uint8Array): Promise<string> {
    this.directory ??= mkdir(this.root, { recursive: true, mode: 0o700 }).then(() => mkdtemp(join(this.root, `${PROFILE_PREFIX}${process.pid}-files-`)))
    const place = join(await this.directory, String(++this.count))
    await mkdir(place, { mode: 0o700 })
    const path = join(place, name)
    await writeFile(path, bytes, { mode: 0o600 })
    return path
  }

  /** Delete every copy. */
  async dispose(): Promise<void> {
    const directory = await this.directory?.catch(() => undefined)
    if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  }
}
