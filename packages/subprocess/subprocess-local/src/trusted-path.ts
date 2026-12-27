/** Removal of the PATH entries that the contents of a repository can fill. */
import { access, realpath } from 'node:fs/promises'
import { devNull, homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

function contains(directory: string, path: string): boolean {
  const between = relative(directory, path)
  return between !== '..' && !between.startsWith(`..${sep}`) && !isAbsolute(between)
}

/** Resolve symlinks of the longest existing prefix, so an entry that is created later still compares equal. */
async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (_missingOrUnreadable) {
    const parent = dirname(path)
    return parent === path ? path : join(await canonical(parent), basename(path))
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (_missingOrUnreadable) {
    return false
  }
}

/**
 * Drop relative PATH entries and those inside `directories` or a repository that encloses one of them. Both the
 * spelling and the symlink-resolved form of each path are compared.
 * @param path - PATH value of this host.
 * @param directories - absolute directories whose contents are untrusted.
 * @param home - home directory. A directory that contains it excludes nothing, because that would also exclude the
 *   programs the user installed there.
 * @returns the remaining entries in order. It is never empty, because POSIX program lookup reads an empty PATH as the
 *   current directory.
 */
export async function trustedPath(path: string, directories: readonly string[], home: string = homedir()): Promise<string> {
  const homes = [home, await canonical(home)]
  const untrusted = new Set<string>()
  const distrust = (directory: string): void => {
    if (!homes.some(home => contains(directory, home))) untrusted.add(directory)
  }
  for (const directory of directories) {
    for (const spelling of new Set([resolve(directory), await canonical(resolve(directory))])) {
      distrust(spelling)
      for (let child = spelling, parent = dirname(child); parent !== child; child = parent, parent = dirname(child)) {
        if (await exists(join(parent, '.git'))) distrust(parent)
      }
    }
  }
  const entries = await Promise.all(path.split(delimiter).filter(entry => isAbsolute(entry)).map(async (entry) => {
    const spellings = [entry, await canonical(entry)]
    return [...untrusted].some(directory => spellings.some(spelling => contains(directory, spelling))) ? [] : [entry]
  }))
  return entries.flat().join(delimiter) || devNull
}
