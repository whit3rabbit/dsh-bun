/**
 * Module cache access on Bun, which exposes no loader internals. Bun lists loaded ES modules and CommonJS modules in
 * `require.cache`, and deleting an entry makes the next import evaluate the file again. It records no links between ES
 * modules, so they are read from the import statements on disk.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import { dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Bun parses JSX in every JavaScript file. */
const SCRIPT_LOADERS: Readonly<Record<string, 'jsx' | 'ts' | 'tsx'>> = {
  '.js': 'jsx', '.mjs': 'jsx', '.cjs': 'jsx', '.jsx': 'jsx', '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx',
}

/** File name no package contains; looking it up makes Bun read a directory and its `package.json` again. */
const ABSENT_FILE = '.dsh-hmr-absent'

/** Whether this process runs on Bun, from source or as a compiled executable. */
export const onBun = 'Bun' in globalThis

/**
 * Specifiers a file imports or requires statically.
 * @param filename Absolute path.
 * @returns The specifiers; none for a file that is missing, does not parse, or is not a script.
 */
function staticImports(filename: string): string[] {
  const loader = SCRIPT_LOADERS[extname(filename)]
  if (loader === undefined) return []
  try {
    return new Bun.Transpiler({ loader }).scanImports(readFileSync(filename))
      .filter(({ kind }) => kind === 'import-statement' || kind === 'require-call').map(({ path }) => path)
  } catch (_error) {
    // A file that was removed or no longer parses is itself a changed module, so its own links are not needed.
    return []
  }
}

/** Package name of a bare specifier. */
function packageName(specifier: string): string {
  return specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/')
}

/** Real directory of the package that a bare specifier names, looked up from a directory as Node does. */
function packageDirectory(name: string, from: string): string | undefined {
  for (let directory = from; ; directory = dirname(directory)) {
    const candidate = join(directory, 'node_modules', name)
    if (existsSync(candidate)) return realpathSync(candidate)
    if (dirname(directory) === directory) return undefined
  }
}

/** Path a specifier resolves to, or `undefined` when it resolves to no file. */
function resolveFile(specifier: string, from: string): string | undefined {
  try {
    const path = Bun.resolveSync(specifier.startsWith('file:') ? fileURLToPath(specifier) : specifier, from)
    return isAbsolute(path) ? path : undefined
  } catch (_error) {
    // The missing dependency of a failed import.
    return undefined
  }
}

/**
 * Read static import links between loaded modules.
 * @param urls Loaded `file:` module URLs.
 * @returns The loaded paths, and a function listing the loaded paths that a file links to.
 */
function linkReader(urls: Iterable<string>): { loaded: ReadonlySet<string>; links: (filename: string) => string[] } {
  const loaded = new Set([...urls].map(url => fileURLToPath(url)))
  const packages = new Map<string, string[]>()
  const packageModules = (name: string, from: string): string[] => {
    const directory = packageDirectory(name, from)
    if (directory === undefined) return []
    const known = packages.get(directory) ?? [...loaded].filter(path => path.startsWith(directory + sep))
    packages.set(directory, known)
    return known
  }
  /** The loaded module a file-relative or `#` specifier names, also when its file has been removed. */
  const fileModules = (specifier: string, from: string): string[] => {
    const target = resolveFile(specifier, from)
    if (target !== undefined) return loaded.has(target) ? [target] : []
    const removed = resolve(from, specifier)
    return [...loaded].filter(path => path === removed || path.startsWith(`${removed}.`) || path.startsWith(join(removed, 'index.')))
  }
  const links = (filename: string): string[] => {
    const from = dirname(filename)
    return staticImports(filename).flatMap((specifier) => {
      if (isBuiltin(specifier)) return []
      if (/^(?:\.{0,2}\/|\.{1,2}$|#|file:)/.test(specifier)) return fileModules(specifier, from)
      // An upgrade can move the file a package name resolves to, so a bare import links to all of the package's modules.
      return packageModules(packageName(specifier), from)
    })
  }
  return { loaded, links }
}

/**
 * Static import links between loaded modules.
 * @param urls Loaded `file:` module URLs.
 * @returns Pairs of importing and imported module URLs.
 */
export function* moduleLinks(urls: Iterable<string>): Generator<[importer: string, imported: string]> {
  const { loaded, links } = linkReader(urls)
  for (const importer of loaded) {
    for (const imported of links(importer)) yield [pathToFileURL(importer).href, pathToFileURL(imported).href]
  }
}

/**
 * Loaded modules that the process entry point imports statically, directly or through other modules.
 * @param urls Loaded `file:` module URLs.
 * @returns The entry point and its modules; only the entry point in an executable, whose own modules are not on disk.
 */
export function entryModules(urls: Iterable<string>): Set<string> {
  const { links } = linkReader(urls)
  const reached = new Set([Bun.main])
  for (const filename of reached) for (const target of links(filename)) reached.add(target)
  return new Set([...reached].map(path => pathToFileURL(path).href))
}

/**
 * Make Bun read the `package.json` of every package directly below a profile's `node_modules` again. Bun keeps a
 * manifest until a lookup in its directory fails, even when the package was replaced.
 * @param profileDir Profile directory.
 */
export function expirePackages(profileDir: string): void {
  const modules = join(profileDir, 'node_modules')
  const names = existsSync(modules) ? readdirSync(modules) : []
  const packages = names.flatMap(name => name.startsWith('@')
    ? readdirSync(join(modules, name)).map(child => join(modules, name, child)) : [join(modules, name)])
  for (const directory of [profileDir, modules, ...packages]) {
    if (existsSync(directory)) expireDirectory(directory)
  }
}

/**
 * Make Bun read one directory and its `package.json` again.
 * @param directory Existing directory; a link expires together with its target.
 */
export function expireDirectory(directory: string): void {
  for (const spelling of new Set([directory, realpathSync(directory)])) resolveFile(join(spelling, ABSENT_FILE), spelling)
}

/**
 * Forget failed imports, so the next import evaluates the files again. Bun keeps a failed module, and every module
 * that imports it, without listing them in `require.cache`; deleting their unlisted entries still clears them.
 * @param entries Specifiers whose import may have failed, with the directory each is resolved from.
 * @param roots Directories, with a trailing separator, that bound the forgotten files.
 */
export function forgetFailedImports(entries: Iterable<{ specifier: string; from: string }>, roots: readonly string[]): void {
  const cache = createRequire(import.meta.url).cache
  const files = new Set([...entries].flatMap(({ specifier, from }) => resolveFile(specifier, from) ?? []))
  for (const filename of files) {
    // Everything a loaded module imports is loaded as well.
    if (cache[filename] !== undefined || !roots.some(root => filename.startsWith(root))) continue
    Reflect.deleteProperty(cache, filename)
    for (const specifier of staticImports(filename)) {
      const target = isBuiltin(specifier) ? undefined : resolveFile(specifier, dirname(filename))
      if (target !== undefined) files.add(target)
    }
  }
}
