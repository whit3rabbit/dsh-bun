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

/** Where systems install programs. */
const SYSTEM_PROGRAMS = '/usr/bin'

/**
 * The home directory as a `writable` directory, for a lookup of a program that must come with the system. A command
 * confined to a workspace that holds the home directory could have written a program there, also in an earlier session.
 * @returns no directory when the home directory holds the installed programs, as `/` or `/usr/sbin` of some system
 *   accounts does.
 */
export function homeDirectories(): string[] {
  const home = homedir()
  return trustedPath(SYSTEM_PROGRAMS, [], { writable: [home] }) === SYSTEM_PROGRAMS ? [home] : []
}

/** What {@link trustedPath} knows beyond the untrusted directories. */
export interface TrustedPathOptions {
  /**
   * Directories that a confined command can write. They exclude their entries even when they contain the home directory,
   * because the command may have put a program there. The file system root excludes only the home directory, or nothing
   * when it is the home directory, because otherwise no installed program would remain.
   */
  readonly writable?: readonly string[]
  /**
   * Home directory; the default is the user's. An untrusted directory that contains it excludes nothing, because that
   * would also exclude the programs the user installed there.
   */
  readonly home?: string
}

/**
 * Drop relative PATH entries, those inside `directories` or a repository that encloses one of them, and those inside
 * the `node_modules` of any directory that encloses one of them. Both the spelling and the symlink-resolved form of
 * each path are compared.
 * @param path - PATH value of this host.
 * @param directories - directories whose contents are untrusted.
 * @param options - writable directories and the home directory.
 * @returns the remaining entries in order. It is never empty, because POSIX program lookup reads an empty PATH as the
 *   current directory.
 */
export function trustedPath(path: string, directories: readonly string[], options: TrustedPathOptions = {}): string {
  const { writable = [], home = homedir() } = options
  const homes = [home, canonical(home)]
  const untrusted = new Set<string>()
  const distrust = (directory: string): void => {
    if (!homes.some(home => contains(directory, home))) untrusted.add(directory)
  }
  for (const directory of writable) {
    const root = resolve(directory)
    const isTop = (directory: string): boolean => dirname(directory) === directory
    for (const spelling of isTop(root) ? homes.filter(home => !isTop(home)) : [root, canonical(root)]) untrusted.add(spelling)
  }
  for (const directory of [...directories, ...writable]) {
    for (const spelling of new Set([resolve(directory), canonical(resolve(directory))])) {
      distrust(spelling)
      // Package scripts add `node_modules/.bin` of their directory and of every directory above it to PATH. A package
      // is not a program that the user installed for all directories, so the home directory is no exception.
      untrusted.add(join(spelling, 'node_modules'))
      for (let child = spelling, parent = dirname(child); parent !== child; child = parent, parent = dirname(child)) {
        untrusted.add(join(parent, 'node_modules'))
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
 * @param writable - directories that a confined command can write; see {@link TrustedPathOptions.writable}.
 * @returns the copy, with every other variable unchanged.
 */
export function trustedPathEnvironment<Env extends Readonly<Record<string, string | undefined>>>(
  env: Env, directories: readonly string[], writable: readonly string[] = [],
): Env & { PATH: string } {
  const key = pathKey(env)
  const copy: Record<string, string | undefined> = { ...env }
  Reflect.deleteProperty(copy, key)
  copy.PATH = trustedPath(env[key] ?? '', directories, { writable })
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
 * @param writable - directories that a confined command can write; see {@link TrustedPathOptions.writable}.
 * @returns the absolute path of the first executable file, or `undefined` when no remaining entry has one. A link to a
 *   program in an excluded directory does not count.
 */
export function trustedExecutable(
  name: string, directories: readonly string[], writable: readonly string[] = [],
): string | undefined {
  return trustedPath(process.env.PATH ?? '', directories, { writable }).split(delimiter)
    .map(directory => join(directory, name))
    .find(candidate => isTrustedProgram(candidate, directories, writable))
}

/**
 * Test a program that a lookup on a {@link trustedPath} found. A trusted entry can hold a link to a program in an
 * excluded directory, as `npm link` creates, next to programs that are fine.
 * @param program - absolute path of the program, not resolved.
 * @param directories - directories whose contents are untrusted.
 * @param writable - directories that a confined command can write; see {@link TrustedPathOptions.writable}.
 * @returns true when the path names an executable file whose real location is not in an excluded directory.
 */
export function isTrustedProgram(program: string, directories: readonly string[], writable: readonly string[] = []): boolean {
  try {
    accessSync(program, constants.X_OK)
    const target = dirname(realpathSync.native(program))
    return statSync(program).isFile() && trustedPath(target, directories, { writable }) === target
  } catch (_missingOrNotExecutable) {
    return false
  }
}
