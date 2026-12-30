#!/usr/bin/env node
/**
 * Command-line entry for dsh.
 * @module @deepseek-ai/dsh/bin
 */

/* v8 ignore file -- built-bin acceptance exercises this self-executing dispatch. */

import { getDshRuntimeVersion, loadLayeredEnv, StartupError } from '@deepseek-ai/dsh-app-boot'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { parseDshArgs } from './args.ts'
import { takeExitWithStdin } from './process-shutdown.ts'
import { reportStartupFailure } from './startup-diagnostics.ts'
import type { RunProfileOptions } from './profile-boot.ts'

// Packages re-run a packaged executable as their worker. `bun bin.ts` is not one: its executable is Bun itself.
// Desktop packaging scripts and their tests import this module on Node, which has no `Bun` global.
const proc = process as unknown as { pkg?: unknown }
if (typeof proc.pkg === 'undefined' && 'Bun' in globalThis && Bun.isStandaloneExecutable) {
  proc.pkg = {}
}

if (typeof process.env.MIMALLOC_PURGE_DELAY === 'undefined') {
  process.env.MIMALLOC_PURGE_DELAY = '0'
}

/** Installation-owned dependencies supplied by a packaged CLI launcher. */
export type RunCliOptions = Pick<RunProfileOptions, 'packageManager'> & {
  /** Permit plugin commands for Desktop's existing profile; reserved for its installed carrier. */
  manageDesktopProfile?: boolean
}

/**
 * Run the public dsh command-line interface.
 * @param options - Package runtime and Desktop profile access supplied by the installation.
 * @returns a promise that settles when the selected command mode finishes.
 */
export async function runCli(options: RunCliOptions = {}): Promise<void> {
  const version = getDshRuntimeVersion()
  const { manageDesktopProfile, ...profileOptions } = options
  const invocation = parseDshArgs(process.argv.slice(2), version, manageDesktopProfile)

  switch (invocation.mode) {
    case 'exit':
      process.exitCode = invocation.exitCode
      return
    case 'profile': {
      const exitWithStdin = takeExitWithStdin(process.env)
      const { runProfile } = await import('./profile-boot.ts')
      try {
        await runProfile({
          environment: loadLayeredEnv('dsh'),
          profile: invocation.profile,
          fromDefaultProfile: invocation.fromDefaultProfile,
          patchFiles: invocation.patches,
          args: invocation.args,
          exitWithStdin,
          ...profileOptions,
        })
      } catch (error) {
        if (!(error instanceof StartupError)) throw error
        await reportStartupFailure(error, { home: resolveDshHome(), version, profile: invocation.profile })
        process.exit(1)
      }
      break
    }
    case 'plugin': {
      const { runPlugin } = await import('./plugin.ts')
      process.exitCode = await runPlugin(invocation.profile, invocation.args, options.packageManager)
      break
    }
    case 'dump-config': {
      const { runDumpConfig } = await import('./dump-config.ts')
      runDumpConfig(
        invocation.profile,
        invocation.defaultOnly,
        invocation.patches,
        invocation.fromDefaultProfile,
      )
      break
    }
    case 'dump-config-schema': {
      const { runDumpConfigSchema } = await import('./dump-config-schema.ts')
      await runDumpConfigSchema(invocation.profile, invocation.patches, invocation.fromDefaultProfile)
      break
    }
    default:
      invocation satisfies never
      throw new Error(`dsh: unhandled invocation mode ${JSON.stringify(invocation)}`)
  }
}

/** Run the private process entry this executable was started for, or the public CLI. */
async function runEntry(): Promise<void> {
  // dsh-sandbox-local passes this argument. It comes first, because the environment may still hold the selectors of the
  // command that the runner starts.
  if (process.platform === 'win32' && process.argv[2] === '--internal-windows-acl-runner') {
    process.argv.splice(2, 1)
    await import('@deepseek-ai/dsh-sandbox-windows-acl/runner')
    return
  }
  const selection = process.env.DSH_SUBPROCESS_RUNNER
  Reflect.deleteProperty(process.env, 'DSH_SUBPROCESS_RUNNER')
  // The PTC host starts this same executable as its worker and marks it only in the environment, so no argument selects it.
  // The entry also requires the control channel inherited from the host, and exits with an error without it.
  if (process.env.DSH_PTC_RUNTIME_NODE === '1') {
    Reflect.deleteProperty(process.env, 'DSH_PTC_RUNTIME_NODE')
    await import('@deepseek-ai/dsh-ptc-runtime-node/process')
  } else if (selection !== undefined) {
    const { runSelectedSubprocessRunner } = await import('@deepseek-ai/dsh-subprocess-local/runner')
    await runSelectedSubprocessRunner(selection)
  } else {
    await runCli()
  }
}

if (import.meta.main) {
  runEntry().catch((err: unknown) => {
    console.error(err)
    process.exit(1)
  })
}
