/** Source-checkout and installed macOS application resolution. */
import { constants } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sourceNativeHelper, sourceNativePackage, type NativeHelperSpec } from '@deepseek-ai/dsh-cua/native-build'
import { installedModule } from '@deepseek-ai/dsh-lazy-require'
import { z } from 'zod'

const NativeApplication = z.object({ bundle: z.string().regex(/^[a-f0-9]{64}$/) }).strict()

/** Legacy signing selection accepted in profiles but ignored by the provider. */
export type SourceSigning = 'ad-hoc' | {
  /** Existing codesign certificate name or SHA-1 fingerprint, without a leading dash or whitespace. */
  identity: string
  /** Absolute keychain path. */
  keychain: string
}

/**
 * Validate the host before resolving a platform-specific application.
 * @param platform - Node host platform.
 * @param architecture - Node host architecture.
 * @returns Supported macOS architecture.
 * @throws When the current host has no native implementation.
 */
export function nativeHostArchitecture(platform: string, architecture: string): NativeHelperSpec['architecture'] {
  if (platform !== 'darwin' || (architecture !== 'arm64' && architecture !== 'x64')) throw new Error('The macOS Computer Use provider requires macOS on Apple silicon or Intel')
  return architecture
}

/**
 * Locate the package files that hold the helper. A standalone executable contains the plugin but not its application,
 * which macOS must open from disk, so the package files are beside the executable there.
 * @returns Package directory; without package files, the one an installation would have beside the executable.
 */
export function nativePackageRoot(): string {
  try {
    return dirname(fileURLToPath(installedModule('@deepseek-ai/dsh-cua-macos/package.json') ?? new URL('../package.json', import.meta.url)))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error
    return join(dirname(process.execPath), 'node_modules', '@deepseek-ai', 'dsh-cua-macos')
  }
}

/**
 * Resolve a local build selection or the signed application included in an installed package.
 * Electron keeps the helper beside the archive so LaunchServices can open the application bundle.
 * @param spec - Package location and host architecture.
 * @returns The executable, or undefined when the source build explicitly skipped it.
 * @throws When the selected application is missing or its receipt is invalid.
 */
export async function resolveNativeExecutable(spec: NativeHelperSpec): Promise<string | undefined> {
  if (await sourceNativePackage(spec.packageRoot, 'packages/computer-use/cua-macos')) return sourceNativeHelper(spec, 'macos')
  const directory = join(spec.packageRoot.replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked'), 'native', 'bin', `darwin-${spec.architecture}`)
  const path = join(directory, 'current.json')
  let receipt: z.infer<typeof NativeApplication>
  try { receipt = NativeApplication.parse(JSON.parse(await readFile(path, 'utf8'))) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    throw new Error(`Computer use helper application is missing from ${directory}; this installation does not include the signed helper`, { cause: error })
  }
  const executable = join(directory, receipt.bundle, 'DSH Computer Use.app', 'Contents', 'MacOS', 'dsh-cua-native')
  await access(executable, constants.X_OK)
  return executable
}
