/**
 * Hand-written types for the registry `scripts/generate-builtin-registry.ts` writes as JavaScript.
 *
 * The registry imports every Host and Client plugin so that Bun embeds them. As TypeScript, it would add all their
 * sources to the CLI's compiler project, which writes their output beside those sources.
 */

/** Loaders for the plugins embedded in the standalone executable, by package specifier. */
export declare const BUILTIN_PLUGINS: Record<string, () => Promise<unknown>>

/** Synchronous loaders for the workspace modules external plugins import from the host, by package specifier. */
export declare const BUILTIN_MODULES: Record<string, () => Record<string, unknown>>
