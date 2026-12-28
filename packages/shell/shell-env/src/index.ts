/**
 * Tool-independent shell environment plugin: owns the `ctx.shellEnv` registry of
 * trusted, per-execution `DSH_*` variables consumed by the model-facing shell
 * tools (`dsh-tool-bash`, `dsh-tool-pwsh`). Built-in shell facts are owned by
 * the registry itself while plugins can register additional, enumerable facts
 * with effect-scoped disposal. A second registration takes ordinary variables,
 * such as proxy settings, for the same calls.
 *
 * @module @deepseek-ai/dsh-shell-env
 */

import { dirname } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { DSH_ENV_PREFIX } from '@deepseek-ai/dsh-shell'
import type { DshEnvironment, DshEnvironmentKey } from '@deepseek-ai/dsh-shell'
import { DSH_HOME_ENV, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { ShellEnvError } from './error.ts'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
// Declares `Context.profileContext`, the launcher-provided profile the built-ins read.
import type {} from '@deepseek-ai/dsh-app-boot'

export { ShellEnvError, type ShellEnvErrorCode } from './error.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    shellEnv: ShellEnvRegistry
  }
}

export const name = 'shell-env'
export const inject: string[] = []

/** Plugin config (all optional — the built-in facts resolve without defaults). */
export interface Config {
  /** DeepSeek Harness home directory exposed as `DSH_HOME`; defaults to `$DSH_HOME` or `~/.dsh`. */
  dshHome?: string
}

/** Runtime configuration schema for the shell-env plugin. */
export const Config: z<Config> = z.object({
  dshHome: z.string(),
})

/** Model-visible metadata for one managed `DSH_*` environment variable. */
export interface BashEnvVariable {
  /** Concise description of the environment fact represented by the variable. */
  description: string
}

/**
 * A plugin contribution to the managed environment of each model shell call.
 * Declared keys make ownership conflicts detectable before the first command;
 * `resolve` computes only the values available for the current execution.
 */
export interface BashEnvContributor {
  /** Stable contributor name used in diagnostics and duplicate detection. */
  name: string
  /** Complete set of `DSH_*` keys this contributor may return. */
  variables: Readonly<Record<DshEnvironmentKey, BashEnvVariable>>
  /**
   * Resolve this contributor's available values for one tool execution.
   * @param execution - the shell tool execution and its optional calling agent.
   * @returns a partial map containing only keys declared in {@link variables}.
   */
  resolve(execution: ToolExecution): Readonly<Partial<Record<DshEnvironmentKey, string>>>
}

/**
 * A plugin contribution of ordinary variables, such as `HTTPS_PROXY`, to model
 * shell calls. Commands may act on these names, so a contributor changes how
 * other programs behave and not only what they can read about the harness.
 */
export interface ShellVariableContributor {
  /** Stable contributor name used in diagnostics and duplicate detection. */
  name: string
  /** Complete set of names this contributor may return; `DSH_*` names are refused. */
  variables: Readonly<Record<string, BashEnvVariable>>
  /**
   * Resolve this contributor's values for one tool execution.
   * @param execution - the shell tool execution and its optional calling agent.
   * @returns a partial map containing only names declared in {@link variables}.
   */
  resolve(execution: ToolExecution): Readonly<Record<string, string>>
}

/** An enumerable declaration returned by {@link ShellEnvRegistry.list}. */
export interface BashEnvVariableInfo extends BashEnvVariable {
  /** Contributor that owns the variable. */
  contributor: string
  /** Declared `DSH_*` environment variable name. */
  key: DshEnvironmentKey
}

const DSH_SHELL_KEY = `${DSH_ENV_PREFIX}SHELL` as const
const DSH_SESSION_ID_KEY = `${DSH_ENV_PREFIX}SESSION_ID` as const
const DSH_PROFILE_KEY = `${DSH_ENV_PREFIX}PROFILE` as const
const DSH_PROFILE_DIR_KEY = `${DSH_ENV_PREFIX}PROFILE_DIR` as const
const DSH_INSTALL_DIR_KEY = `${DSH_ENV_PREFIX}INSTALL_DIR` as const
const DSH_NODE_EXECUTABLE_KEY = `${DSH_ENV_PREFIX}NODE_EXECUTABLE` as const
const RESERVED_BASH_ENV_KEYS = new Set<DshEnvironmentKey>([
  DSH_HOME_ENV,
  DSH_SHELL_KEY,
  DSH_SESSION_ID_KEY,
  DSH_PROFILE_KEY,
  DSH_PROFILE_DIR_KEY,
  DSH_INSTALL_DIR_KEY,
  DSH_NODE_EXECUTABLE_KEY,
])
const BASH_ENV_KEY_SUFFIX = /^[A-Z][A-Z0-9_]*$/
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** The part of both contributor kinds that registration and collection share. */
interface Contributor<K extends string> {
  name: string
  variables: Readonly<Record<K, BashEnvVariable>>
  resolve(execution: ToolExecution): Readonly<Partial<Record<K, string>>>
}

/** Windows reads names without case, so two plugins may not own spellings of one name. */
function ownedKey(key: string): string {
  return key.toUpperCase()
}

/** Merge every contributor's checked values into `values`, in contributor-name order. */
function resolveInto<K extends string>(
  values: Record<K, string>,
  contributors: ReadonlyMap<string, Contributor<K>>,
  execution: ToolExecution,
): void {
  for (const contributor of [...contributors.values()].sort((left, right) => left.name.localeCompare(right.name))) {
    for (const [rawKey, value] of Object.entries(contributor.resolve(execution))) {
      const key = rawKey as K
      if (!Object.hasOwn(contributor.variables, key)) {
        throw new ShellEnvError(`bash env contributor "${contributor.name}" returned undeclared key "${key}"`, 'SHELL_ENV_CONTRIBUTION_INVALID')
      }
      if (typeof value !== 'string') {
        throw new ShellEnvError(
          `bash env contributor "${contributor.name}" returned a non-string value for "${key}"`,
          'SHELL_ENV_CONTRIBUTION_INVALID',
        )
      }
      values[key] = value
    }
  }
}

/** Freeze a copy of `values` with sorted keys. */
function sortedSnapshot<K extends string>(values: Record<K, string>): Record<K, string> {
  return Object.freeze(Object.fromEntries(
    Object.entries<string>(values).sort(([left], [right]) => left.localeCompare(right)),
  )) as Record<K, string>
}

/**
 * Registry (`ctx.shellEnv`) for trusted, per-execution `DSH_*` variables.
 * The namespace is rebuilt for every model shell call: ambient `DSH_*` values
 * are discarded by the executor, then the registry's current snapshot is
 * injected. Built-in shell facts remain owned by the registry itself while
 * plugins can register additional, enumerable facts with effect-scoped
 * disposal. Plugins can also contribute ordinary variables, which are collected
 * separately and never mix with the managed namespace.
 */
export class ShellEnvRegistry extends Service {
  private readonly contributors = new Map<string, BashEnvContributor>()
  private readonly variableContributors = new Map<string, ShellVariableContributor>()
  private readonly keyOwners = new Map<string, string>()
  private readonly dshHome: string

  /**
   * Create and install the `ctx.shellEnv` service.
   * @param ctx - Cordis context that owns the service and registrations.
   * @param config - home-directory configuration for the built-in variables.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'shellEnv')
    this.dshHome = resolveDshHome(config.dshHome)
  }

  /**
   * Register one environment contributor. Names and keys are unique; built-in
   * keys are reserved. Registration is disposed with the calling plugin fiber.
   * @param contributor - declared key ownership and per-execution resolver.
   * @returns the disposer that unregisters the contribution.
   */
  register(contributor: BashEnvContributor): () => void {
    return this.install(this.contributors, contributor, (key) => {
      if (!key.startsWith(DSH_ENV_PREFIX)
        || !BASH_ENV_KEY_SUFFIX.test(key.slice(DSH_ENV_PREFIX.length))) {
        throw new Error(`bash env contributor "${contributor.name}" declared invalid key "${key}"`)
      }
      if (RESERVED_BASH_ENV_KEYS.has(key)) {
        throw new Error(`bash env contributor "${contributor.name}" cannot own reserved key "${key}"`)
      }
    })
  }

  /**
   * Register one contributor of ordinary variables, such as `HTTPS_PROXY`, for
   * model shell calls. It cannot declare a `DSH_*` name in any letter case;
   * those belong to {@link register}. Registration is disposed with the calling
   * plugin fiber.
   * @param contributor - declared names and per-execution resolver.
   * @returns the disposer that unregisters the contribution.
   */
  registerVariables(contributor: ShellVariableContributor): () => void {
    return this.install(this.variableContributors, contributor, (key) => {
      if (!VARIABLE_NAME.test(key) || key.toUpperCase().startsWith(DSH_ENV_PREFIX)) {
        throw new Error(`bash env contributor "${contributor.name}" declared invalid key "${key}"`)
      }
    })
  }

  private install<K extends string>(
    contributors: Map<string, Contributor<K>>,
    contributor: Contributor<K>,
    checkKey: (key: K) => void,
  ): () => void {
    const dispose = this.ctx.effect(function* (this: ShellEnvRegistry) {
      if (contributor.name.trim().length === 0) {
        throw new Error('bash env contributor name must be non-empty')
      }
      if (contributors.has(contributor.name)) {
        throw new Error(`bash env contributor "${contributor.name}" is already registered`)
      }

      const variables = Object.entries(contributor.variables) as [K, BashEnvVariable][]
      for (const [key, variable] of variables) {
        checkKey(key)
        if (variable.description.trim().length === 0) {
          throw new Error(`bash env contributor "${contributor.name}" must describe "${key}"`)
        }
        const owner = this.keyOwners.get(ownedKey(key))
        if (owner !== undefined) {
          throw new Error(`bash env key "${key}" is already owned by contributor "${owner}"; contributor "${contributor.name}" cannot also own it`)
        }
      }

      contributors.set(contributor.name, contributor)
      for (const [key] of variables) this.keyOwners.set(ownedKey(key), contributor.name)
      yield () => {
        contributors.delete(contributor.name)
        for (const [key] of variables) this.keyOwners.delete(ownedKey(key))
      }
    }.bind(this), 'bashEnv.register()')
    return () => void dispose()
  }

  /**
   * Build the trusted `DSH_*` snapshot for one shell tool execution.
   * @param execution - the current tool execution.
   * @returns an immutable environment overlay containing built-ins and current contributions.
   */
  collect(execution: ToolExecution): DshEnvironment {
    const values: Record<DshEnvironmentKey, string> = {
      [DSH_HOME_ENV]: this.dshHome,
      [DSH_SHELL_KEY]: '1',
    }
    // A single-executable application runs its embedded entry instead of a script argument. The
    // browser worker image and Bun answer no `node:sea`, so the module is looked up at run time.
    const sea = process.getBuiltinModule('node:sea') as typeof import('node:sea') | undefined
    const { Bun: bun } = globalThis as { Bun?: { isStandaloneExecutable?: boolean } }
    if (sea?.isSea() !== true && bun?.isStandaloneExecutable !== true) values[DSH_NODE_EXECUTABLE_KEY] = process.execPath
    if (execution.agent !== undefined) {
      values[DSH_SESSION_ID_KEY] = execution.agent.session.header.id
    }
    const profile = this.ctx.get('profileContext')
    if (profile !== undefined) {
      values[DSH_PROFILE_KEY] = profile.name
      values[DSH_PROFILE_DIR_KEY] = profile.dir
      values[DSH_INSTALL_DIR_KEY] = dirname(profile.installAnchor)
    }

    resolveInto(values, this.contributors, execution)
    return sortedSnapshot(values)
  }

  /**
   * Build the ordinary variables contributed for one shell tool execution. Shell
   * tools pass them as the request's `env`, so managed `DSH_*` facts still win.
   * @param execution - the current tool execution.
   * @returns the contributed variables, or undefined when no contributor returned any.
   */
  collectVariables(execution: ToolExecution): Record<string, string> | undefined {
    const values: Record<string, string> = {}
    resolveInto(values, this.variableContributors, execution)
    return Object.keys(values).length === 0 ? undefined : sortedSnapshot(values)
  }

  // TODO(bash-env-list-builtins): Include registry-owned built-ins before diagnostics,
  // prompt, or UI code treats list() as an exhaustive environment catalog.
  /**
   * Enumerate plugin-contributed variables without executing their resolvers.
   * @returns declarations sorted by environment variable name.
   */
  list(): BashEnvVariableInfo[] {
    return [...this.contributors.values()]
      .flatMap(contributor => Object.entries(contributor.variables).map(([key, variable]) => ({
        contributor: contributor.name,
        description: variable.description,
        key: key as DshEnvironmentKey,
      })))
      .sort((left, right) => left.key.localeCompare(right.key))
  }
}

/**
 * Load the shell-env plugin: register the `ctx.shellEnv` registry service.
 * @param ctx - Cordis context that owns the service and registrations.
 * @param config - home-directory configuration for the built-in variables.
 */
export function apply(ctx: Context, config: Config = {}): void {
  new ShellEnvRegistry(ctx, config)
}
