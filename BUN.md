# Bun in this fork

This file tracks what the fork uses from Bun, which Bun options were tried and rejected, and what is still open. Update it in the same pull request as any change to a Bun API, compile flag or Bun-specific workaround, and add measurements with their date, machine and Bun version.

The fork requires Bun 1.5.0 or later (`engines.bun` in [package.json](package.json)). Rules that a change must follow are in [AGENTS.md](AGENTS.md#strict-engineering-rules). Benchmark comparisons with upstream are in [README.md](README.md#benchmarks).

## Where Bun is used

Vitest runs on Node, so code in `packages/` checks for Bun at run time and keeps a path for Node.

### Runtime APIs

| Bun feature | Used for | Code |
| --- | --- | --- |
| `Bun.Transpiler` | Removes TypeScript types from PTC programs, with dead-code elimination off so that a final expression stays the result | [execution.ts](packages/ptc-runtime/ptc-runtime-node/src/execution.ts) |
| `Bun.Transpiler.scanImports`, `require.cache` | Plugin reload: finds the modules a change affects and evaluates them again | [bun-modules.ts](packages/boot/hmr/src/bun-modules.ts) |
| `Bun.diff` | Line diffs for `write` and `edit` results; `structuredPatch` slows down with the square of the changed lines | [diff.ts](packages/fs/tool-fs/src/diff.ts) |
| `Bun.TOML` | Reads the npm registry from `bunfig.toml` | [bun-registry.ts](packages/boot/plugin-manager/src/bun-registry.ts) |
| `Bun.plugin` | Gives plugins on disk the module instances inside the executable, and keeps the executable's own imports out of the working directory | [builtin-modules.ts](apps/cli/src/builtin-modules.ts), [compile-binary.ts](scripts/compile-binary.ts) |
| `Bun.Terminal` | Terminals on macOS and Linux when `node-pty` does not load | [bun-terminal.ts](packages/subprocess/subprocess-local/src/bun-terminal.ts) |
| `Bun.Image` | Images when Sharp does not load | [bun-image.ts](packages/attachment/attachment-local/src/bun-image.ts) |
| `bun:ffi` | Session locks without the native addon (`flock`), and Windows file, lock and working-set calls | [bun-flock.ts](packages/session/session-persistence-jsonl/src/bun-flock.ts), [session win32.ts](packages/session/session-persistence-jsonl/src/win32.ts), [fs win32.ts](packages/fs/fs-local/src/win32.ts), [web server](packages/host/webserver/src/index.ts) |
| `Bun.gc` | Collects startup garbage 1.5 seconds after the web server starts | [web server](packages/host/webserver/src/index.ts) |
| `BUN_BE_BUN=1` | Runs the Bun package manager inside the executable to install plugins | [operations.ts](packages/boot/plugin-manager/src/operations.ts) |

The web server listens through `node:http`, not `Bun.serve`. An Elysia instance is attached as `ctx.webServer.elysia`, but no package in this repository adds a route to it, so requests skip it. A route added there would run without the login check that `ctx.webServer` routes get, and would not receive the request body.

### Build and checks

| Bun feature | Used for |
| --- | --- |
| Workspaces, `bun.lock`, `patchedDependencies` | Replace pnpm for the fork build |
| The `bun` export condition | Runs packages from their TypeScript sources |
| `bun build --compile` | The CLI and the desktop sidecar, through [compile-binary.ts](scripts/compile-binary.ts) |
| `bun check` | `bun run check:types`, compared with a recorded baseline |
| `bun lint` | `bun run lint` |
| `bun test` | Tests of behavior that Vitest on Node cannot reach, in `*.test.ts` files |

## Executable flags

[compile-binary.ts](scripts/compile-binary.ts) sets the flags for every shipped executable.

| Flag | Reason |
| --- | --- |
| `--bytecode --format=esm` | Skips parsing at startup. The entry point uses top-level `await`, which needs ESM. |
| `--no-compile-autoload-dotenv`, `--no-compile-autoload-bunfig` | Keep files in an unreviewed working directory from running code or changing settings. |
| `--minify-whitespace`, `--minify-syntax` | Reduce the size by about 7 MB. Function parameters keep their names. |
| `--banner` | Adds the import resolver to the entry point and to every Worker. |
| `--asset` | Embeds the web UI and the files that packages read at run time. |

Never add these:

| Flag | What breaks |
| --- | --- |
| `--minify`, `--minify-identifiers`, `--minify-restructure` | RPC calls: the gateway reads parameter names from function source. `test:clean-binary` rejects them. |
| `--trim`, `--aot` | Plugin installs: both remove the Bun command line that `BUN_BE_BUN=1` needs. |

## Bun 1.5 size and speed work

Measured on 2026-12-27 on an Apple silicon Mac with Bun 1.5.0, as the median of five rounds that alternate between the two executables, with [benchmark.ts](scripts/benchmark.ts). Ranges are in parentheses.

| Metric | Before (`4fc5564fc3`) | After (`26eaf32422`) |
| --- | --- | --- |
| Executable size | 249.3 MB | 214.4 MB |
| Time to first page | 661 ms (634-700) | 635 ms (573-699) |
| Idle memory | 374 MB (371-380) | 371 MB (369-387) |
| Requests per second | 3938 (3748-3964) | 4213 (4182-4301) |
| p95 / p99 latency | 46.0 / 58.9 ms | 43.5 / 44.3 ms |

Size and throughput improved. The startup and memory ranges overlap, so those differences are not established.

| Change | Effect |
| --- | --- |
| Web files are embedded only as Zstandard copies and sent as they are to clients that accept `zstd` | About 27 MB smaller |
| Whitespace and syntax minification | About 7 MB smaller |
| Headers of a response with a known length leave with its first chunk, and requests skip Elysia when it has no routes | More requests per second |
| Cold session archives are compressed while they are read | Peak memory growth for 60,000 events fell from 297 MB to 42 MB; time rose from 151 ms to 174 ms |
| The xterm emulator is embedded, with `Bun.Terminal` and `Bun.Image` as fallbacks | The executable alone runs terminals and images on macOS and Linux |
| The desktop sidecar no longer ships a second copy of the web UI | Smaller installers; not measured |

## Tried and not adopted

| Option | Result |
| --- | --- |
| `--bytecode-depth=1` | 12.6 MB smaller, but startup measured about 5% slower (601 ms against 572 ms, 7 rounds, overlapping ranges). A longer benchmark is open. |
| `--smol` | No clear difference in 3 rounds. |
| `--compile-jit-policy=4` | No startup gain. Only the web server reset it, so other profiles would have kept the higher JIT thresholds. |
| `--legal-comments=none` | Removed license notices to save about 16 KB. |
| `Bun.shrink` | Deprecated, and idle memory did not change. |
| `MIMALLOC_PURGE_DELAY=0` in the Docker image | No measurable effect. |
| `Bun.zstdCompressSync` for session logs | Leaves out the frame checksum that the logs rely on, and was not usefully faster. |
| `Bun.JSONL.parseChunk` for session logs | Not usefully faster. |
| Automatic response compression in the web server | Streamed responses hung, and empty streams closed the connection. |
| Buffering whole responses in the web server | Kept reading the body after the client disconnected. |
| `Bun.Terminal` in place of `node-pty` | See the next section. |

## Known limits and workarounds

- **`Bun.Terminal` cannot pause.** Bun keeps reading while the adapter is paused, so a fast command grew memory by 455 MB in 2 seconds on macOS. `node-pty` stops reading, so it is still shipped and preferred.
- **`node-pty` streams need a patch on Bun.** Bun's tty stream closes the terminal on `EAGAIN`. Packaging installs [a replacement stream](scripts/node-pty-bun-readstream.cjs) that retries.
- **`Bun.Image` is not identical to Sharp.** Its bytes differ and it does not convert wide-gamut colors to sRGB. `resize` needs a width, so the adapter passes the largest JPEG side when only a height is limited.
- **CommonJS exports differ between runtimes.** Node exposes `rrule` only as a default export, while Bun loads its ES module. [rrule.ts](packages/util/time/src/rrule.ts) accepts both.
- **Package files inside the executable** need `embeddedFile()`, and native addons need a literal `require()`. See [AGENTS.md](AGENTS.md#tagging--release-pipeline).
- **Other pitfalls** with Bun as package manager, test runner and plugin reloader are in [Fork gotchas](AGENTS.md#fork-gotchas).

## Open work

- Benchmark `--bytecode-depth=1` over more rounds.
- Try a bytecode order file, which has not been measured. Do not commit order files.
- Confirm the Windows desktop app after the `web-dist` removal: its install manifest now comes from `binaries/package.json`.
- Fix the desktop specs that fail on `master` too (found on 2026-12-27). `prepared-runtime-smoke` and `primary-runtime-signing` do not load, because [bin.ts](apps/cli/src/bin.ts) reads `Bun` without checking for it. Three `project-manager` tests expect new profiles without the `@deepseek-ai/schemastery` dependency that the fork adds.

## How to measure

1. Build each variant with `bun run build:binary:prebuilt` and copy it to its own folder as `dist/dsh-bun`.
2. Run `bun <repository>/scripts/benchmark.ts --rounds 1` in each folder in turn, on an idle machine. Repeat for at least five rounds, or ten when the difference is near 5%.
3. Compare medians and ranges. Treat overlapping ranges as no result.
4. Run `bun run test:clean-binary` and `bun run test:external-plugins` before adopting a flag.
