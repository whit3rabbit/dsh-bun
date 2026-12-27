/**
 * Program lookup that ignores the PATH entries that the contents of a repository can fill.
 *
 * The functions are synchronous because process launches are: a lookup must not yield between the choice of a program
 * and its start.
 * @module @deepseek-ai/dsh-trusted-path
 */
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs'
import { devNull, homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

function contains(directory: string, path: string): boolean {
  const between = relative(directory, path)
  return between !== '..' && !between.startsWith(`..${sep}`) && !isAbsolute(between)
}

/** Resolve symlinks of the longest existing prefix, so an entry that is created later still compares equal. */
function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch (_missingOrUnreadable) {
    const parent = dirname(path)
    return parent === path ? path : join(canonical(parent), basename(path))
  }
}

/**
 * Drop relative PATH entries and those inside `directories` or a repository that encloses one of them. Both the
 * spelling and the symlink-resolved form of each path are compared.
 * @param path - PATH value of this host.
 * @param directories - directories whose contents are untrusted.
 * @param home - home directory. A directory that contains it excludes nothing, because that would also exclude the
 *   programs the user installed there.
 * @returns the remaining entries in order. It is never empty, because POSIX program lookup reads an empty PATH as the
 *   current directory.
 */
export function trustedPath(path: string, directories: readonly string[], home: string = homedir()): string {
  const homes = [home, canonical(home)]
  const untrusted = new Set<string>()
  const distrust = (directory: string): void => {
    if (!homes.some(home => contains(directory, home))) untrusted.add(directory)
  }
  for (const directory of directories) {
    for (const spelling of new Set([resolve(directory), canonical(resolve(directory))])) {
      distrust(spelling)
      for (let child = spelling, parent = dirname(child); parent !== child; child = parent, parent = dirname(child)) {
        if (existsSync(join(parent, '.git'))) distrust(parent)
      }
    }
  }
  return path.split(delimiter).filter((entry) => {
    if (!isAbsolute(entry)) return false
    const spellings = [entry, canonical(entry)]
    return ![...untrusted].some(directory => spellings.some(spelling => contains(directory, spelling)))
  }).join(delimiter) || devNull
}

/**
 * Copy an environment and apply {@link trustedPath} to its PATH, for a child that looks programs up itself.
 * @param env - environment to copy. On Windows its PATH key may have any case.
 * @param directories - directories whose contents are untrusted.
 * @returns the copy, with every other variable unchanged.
 */
export function trustedPathEnvironment<Env extends Readonly<Record<string, string | undefined>>>(
  env: Env, directories: readonly string[],
): Env & { PATH: string } {
  const key = pathKey(env)
  const copy: Record<string, string | undefined> = { ...env }
  Reflect.deleteProperty(copy, key)
  copy.PATH = trustedPath(env[key] ?? '', directories)
  return copy as Env & { PATH: string }
}

function pathKey(env: Readonly<Record<string, string | undefined>>): string {
  if (env.PATH !== undefined || process.platform !== 'win32') return 'PATH'
  return Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH'
}

/**
 * Find a POSIX program on this process's PATH after {@link trustedPath}, so that it can be started by absolute path.
 * A bare name would be looked up again at launch, in the child's working directory for a relative entry.
 * @param name - program name without a directory.
 * @param directories - directories whose contents are untrusted.
 * @returns the absolute path of the first executable file, or `undefined` when no remaining entry has one.
 */
export function trustedExecutable(name: string, directories: readonly string[]): string | undefined {
  return trustedPath(process.env.PATH ?? '', directories).split(delimiter)
    .map(directory => join(directory, name))
    .find((candidate) => {
      try {
        accessSync(candidate, constants.X_OK)
        return statSync(candidate).isFile()
      } catch (_missingOrNotExecutable) {
        return false
      }
    })
}
