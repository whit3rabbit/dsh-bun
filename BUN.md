# Bun in this fork

This file is the record of the fork's Bun work: what it uses from Bun, which options were tried and rejected, what is still open, and [every commit](#commit-record) that took part. Update it in the same pull request as any change to a Bun API, compile flag or Bun-specific workaround, and add measurements with their date, machine and Bun version.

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
| `Bun.isStandaloneExecutable` | Tells the compiled executable from `bin.ts` run by Bun | [lazy-require](packages/util/lazy-require/src/index.ts), [bin.ts](apps/cli/src/bin.ts) |
| `Bun.plugin` | Gives plugins on disk the module instances inside the executable, and keeps the executable's own imports out of the working directory | [builtin-modules.ts](apps/cli/src/builtin-modules.ts), [compile-binary.ts](scripts/compile-binary.ts) |
| `Bun.Terminal`, through `Bun.spawn({ terminal })` | Terminals on macOS and Linux when `node-pty` does not load | [bun-terminal.ts](packages/subprocess/subprocess-local/src/bun-terminal.ts) |
| `Bun.Image` | Images when Sharp does not load | [bun-image.ts](packages/attachment/attachment-local/src/bun-image.ts) |
| `bun:ffi` | Session locks without the native addon (`flock`), and Windows file, lock and working-set calls | [bun-flock.ts](packages/util/file-lock/src/bun-flock.ts), [lock win32.ts](packages/util/file-lock/src/win32.ts), [session win32.ts](packages/session/session-persistence-jsonl/src/win32.ts), [fs win32.ts](packages/fs/fs-local/src/win32.ts), [web server](packages/host/webserver/src/index.ts), [web-app](packages/bundle/web-app/src/index.ts) |
| `Bun.gc` | Collects startup garbage 1.5 seconds after start, and on Windows also trims the working set. The same code is in two places, so `dsh web` does it twice. | [web server](packages/host/webserver/src/index.ts), [web-app](packages/bundle/web-app/src/index.ts) |
| `BUN_BE_BUN=1` | Runs the Bun package manager inside the executable to install plugins | [operations.ts](packages/boot/plugin-manager/src/operations.ts) |

The web server listens through `node:http`, not `Bun.serve`. An Elysia instance is attached as `ctx.webServer.elysia`, but no package in this repository adds a route to it, so requests skip it. A route added there would run without the login check that `ctx.webServer` routes get, and would not receive the request body.

### Build and checks

| Bun feature | Used for |
| --- | --- |
| Workspaces, `bun.lock`, `patchedDependencies` | Replace pnpm for the fork build. The inherited `build:lib`, `build:desktop` and Electron package scripts still call pnpm. pnpm takes Bun's `node_modules` for outdated, so `pnpm run` and `pnpm exec` installed again and rewrote `pnpm-lock.yaml`; `verifyDepsBeforeRun: false` in [pnpm-workspace.yaml](pnpm-workspace.yaml) stops that. |
| `bun run --bun` | Runs tsdown and Vite on Bun in `bun run build`. tsdown's configurations import workspace TypeScript with parameter properties, which Node's type stripping rejects. |
| `'Bun' in globalThis`, `process.versions.bun` | Build scripts start Bun through `process.execPath`, or `bun` from `PATH` when they run on Node. The native addon takes its headers from `node-api-headers`, because Bun ships none. |
| The `bun` export condition | Runs packages from their TypeScript sources |
| `bun build --compile` | The CLI and the desktop sidecar, through [compile-binary.ts](scripts/compile-binary.ts) |
| `bun check` | `bun run check:types`, compared with a recorded baseline |
| `bun lint` | `bun run lint` |
| `bun test` | Tests of behavior that Vitest on Node cannot reach, in `*.test.ts` files, and the `node:test` files in `.github`. `test:external-plugins` starts only `bun-reload.test.ts`; run the others by hand. |

## Executable flags

[compile-binary.ts](scripts/compile-binary.ts) sets the flags for every shipped executable.

| Flag | Reason |
| --- | --- |
| `--bytecode --format=esm` | Skips parsing at startup. The entry point uses top-level `await`, which needs ESM. |
| `--no-compile-autoload-dotenv`, `--no-compile-autoload-bunfig` | Keep files in an unreviewed working directory from running code or changing settings. |
| `--minify-whitespace`, `--minify-syntax` | Reduce the size by about 7 MB. Neither renames parameters. |
| `--banner` | Adds the import resolver to the entry point and to every Worker. |
| `--asset` | Embeds the web UI and the files that packages read at run time. |

Never add these:

| Flag | What breaks |
| --- | --- |
| `--minify`, `--minify-identifiers`, `--minify-restructure` | RPC calls to services without a TypeRT manifest: the gateway reads their parameter names from function source. Step 1 of `test:clean-binary` rejects these flags in the build scripts; it does not inspect the executable. |
| `--trim`, `--aot` | Plugin installs: both remove the Bun command line that `BUN_BE_BUN=1` needs. |

## Inside the executable

- **RPC parameter names** come from embedded TypeRT manifests. The compiler renames colliding parameters even without a minify flag (`options` became `options2`), so function source is only the fallback for services without a manifest.
- **Built-in plugins** come from a registry that [generate-builtin-registry.ts](scripts/generate-builtin-registry.ts) writes before each compile. Optional add-ons come from [embedded-bundles.ts](scripts/embedded-bundles.ts).
- **Installed plugins:** the executable does not read a package's `exports` or `main`, so [package-indices.ts](packages/boot/app-boot/src/package-indices.ts) writes entry files into installed packages. A source run does not. From reading the code, the write follows links into linked checkouts. [profile-boot.ts](apps/cli/src/profile-boot.ts) also deletes profile copies of built-in packages, which would otherwise replace them.
- **Helper processes:** the executable starts itself again as the PTC worker, the subprocess runner and the Windows sandbox runner. [bin.ts](apps/cli/src/bin.ts) handles these before it reads arguments.
- **Files and modules:** package files need `embeddedFile()`, modules that another process imports by URL need an entry in `EMBEDDED_MODULES` in [compile-binary.ts](scripts/compile-binary.ts), and packages beside the executable need `installedModule()`.
- **Native code:** Windows executables embed `koffi`. Other native modules are beside the executable; see [AGENTS.md](AGENTS.md#tagging--release-pipeline). The macOS app needs the `allow-jit` and `disable-library-validation` entitlements.
- **The working directory is untrusted.** At startup, dsh takes no module, web page, client plugin, preset skill, `ripgrep` or Bun settings file from it. A project's `.env` is read only with `DSH_PROJECT_ENV=1`.

## Bun 1.5 size and speed work

Measured on 2026-12-27 on an Apple silicon Mac with Bun 1.5.0, as the median of five rounds that alternate between the two executables, with [benchmark.ts](scripts/benchmark.ts). Ranges are in parentheses.

| Metric | Before (`4fc5564fc3`) | After (`26eaf32422`) |
| --- | --- | --- |
| Executable size | 249.3 MB | 214.4 MB |
| Time to first page | 661 ms (634-700) | 635 ms (573-699) |
| Idle memory | 374 MB (371-380) | 371 MB (369-387) |
| Requests per second | 3938 (3748-3964) | 4213 (4182-4301) |
| p95 / p99 latency | 46.0 / 58.9 ms | 43.5 / 44.3 ms |

The other figures dated 2026-12-27 in this file come from the same machine and from scripts that are not in the repository.

After the merge of DSH 0.4.0-rc.1 (`a064830a5f`) the executable is 239.3 MB, against 279.8 MB for `master` at `962473fee1`. The growth since the table comes from upstream.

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
| `--bytecode-depth=1` | 13.1 MB smaller, but startup is about 6% slower. See [Bytecode depth and order file](#bytecode-depth-and-order-file). |
| `--bytecode-order` | No faster startup and only 0.8 MB smaller. The lower RSS is memory that the operating system can already reclaim. See [Bytecode depth and order file](#bytecode-depth-and-order-file). |
| `--smol` | No clear difference in 3 rounds. |
| `--compile-jit-policy=4` | No startup gain. Only the web server reset it, so other profiles would have kept the higher JIT thresholds. |
| `--legal-comments=none` | Removed license notices to save about 16 KB. |
| UPX compression of the sidecar | Offered through `COMPRESS_BINARY=1` from 2026-10-17 to 2026-12-27, never used by a workflow, and removed. |
| `Bun.shrink` | Deprecated, and idle memory did not change. |
| `MIMALLOC_PURGE_DELAY=0` in the Docker image | No measurable effect. [bin.ts](apps/cli/src/bin.ts) and the desktop shell still set it; whether setting it inside the running process has an effect is unknown. |
| `Bun.zstdCompressSync` for session logs | Leaves out the frame checksum that the logs rely on, and was not usefully faster. |
| `Bun.JSONL.parseChunk` for session logs | Not usefully faster. |
| Automatic response compression in the web server | Streamed responses hung, and empty streams closed the connection. |
| Buffering whole responses in the web server | Kept reading the body after the client disconnected. |
| `Bun.Terminal` in place of `node-pty` | See the next section. |

### Bytecode depth and order file

`--bytecode-depth=1` compiles only the top level of each module and the functions declared directly in it; Bun compiles deeper functions from source when they are first called. `--bytecode-order` places the functions that a recorded run used together at the front of the bytecode.

Measured on 2026-12-27 on an Apple silicon Mac (14 cores, 36 GB, on battery power) with Bun 1.5.0 at `26eaf32422`. Each order file was recorded from a web session and a `--help` run of a build with the same depth and no order file. Values are medians with their full range.

| Metric | Shipped flags | Depth 1 | Order file | Both |
| --- | --- | --- | --- | --- |
| Executable size | 214.4 MB | 201.3 MB | 213.7 MB | 200.8 MB |
| Time to first page, 32 rounds | 604 ms (578-919) | 648 ms (610-1043) | 603 ms (576-1096) | 642 ms (610-872) |
| Difference in the same round, 95% interval | | 36 ms slower (27 to 46) | 2 ms slower (-10 to 10) | 34 ms slower (25 to 45) |
| `--help` | 24 ms (22-26) | 25 ms (21-29) | 24 ms (20-25) | 26 ms (22-30) |
| Idle memory (RSS) | 386 MB (381-392) | 360 MB (352-365) | 368 MB (365-372) | 350 MB (344-358) |
| Idle physical footprint | 216 MB (214-220) | 216.5 MB (212-219) | 216 MB (211-218) | Not measured |
| Requests per second | 4239 (4031-4466) | 4182 (3911-4513) | 4182 (3992-4400) | 4167 (3888-4320) |
| p95 / p99 latency | 57.5 / 59.3 ms | 57.9 / 60.6 ms | 55.8 / 62.7 ms | 59.2 / 61.2 ms |

Time to first page comes from a separate run that measured only startup. A build on the same Mac overlapped its last rounds; the first 28 rounds alone give the same result (depth 1 is 31 ms slower, interval 25 to 45). Physical footprint has 10 samples with four servers running at once. The other rows come from 12 rounds of [benchmark.ts](scripts/benchmark.ts), in which startup ranged too widely to separate the variants.

- **Depth 1 is rejected for startup.** It was slower in 29 of 32 rounds, and an order file does not recover the loss.
- **The order file is rejected for lack of benefit.** RSS fell by about 18 MB in every round, but the physical footprint did not change. The difference is unmodified pages of the executable, which the operating system can drop when it needs memory. A second compile and a recording step in every build are not worth 0.8 MB.
- **Adopting an order file later** needs one recording, not one for each release target. Bun matches functions by a hash of their syntax and documents that one file works for every `--target`. Builds for Linux x64, Windows x64 and Intel Macs accepted the file recorded on Apple silicon; they were not run. Record by running a first build with `BUN_BYTECODE_ORDER_OUT=<file>`; Bun writes the file when the process exits normally.
- **Verification:** the order file build passed `test:clean-binary` and `test:external-plugins`. The depth 1 builds were not run through them.

## Known limits and workarounds

- **`Bun.Terminal` cannot pause.** Bun keeps reading while the adapter is paused, so a fast command grew memory by 455 MB in 2 seconds on macOS. `node-pty` stops reading, so it is still shipped and preferred.
- **`node-pty` streams need a patch on Bun.** Bun's tty stream closes the terminal on `EAGAIN`. Packaging installs [a replacement stream](scripts/node-pty-bun-readstream.cjs) that retries.
- **`Bun.Image` is not identical to Sharp.** Its bytes differ and it does not convert wide-gamut colors to sRGB. `resize` needs a width, so the adapter passes the largest JPEG side when only a height is limited.
- **Windows calls can report success without acting.** When neither `bun:ffi` nor `koffi` loads, [file security calls](packages/fs/fs-local/src/win32.ts) change nothing. [Session locks](packages/util/file-lock/src/win32.ts) fail with an error instead.
- **Inherited pipes on Windows:** Bun's `Socket` constructor opens them for writing only, so [control.ts](packages/subprocess/subprocess/src/control.ts) uses `Socket.connect({ fd })`.
- **Extra pipes of a child process** exist only after its `spawn` event, so [launch.ts](packages/experimental/browser-cdp/src/launch.ts) waits for it. Nobody has checked the browser add-on on Windows, where it needs two of them.
- **Computer Use** does not work in the single-file download on macOS, nor on Windows.
- **Snapshot tests** start the CLI source with `bun`, which must be on `PATH`. CI does not run them. Run the SDK and ACP ones with `bunx --bun vitest run --config vitest.snapshot.config.ts snapshots/sdk snapshots/acp`: they start dsh with the runtime of Vitest, and Node cannot import its YAML files.
- **Arguments:** Bun drops a `--` that follows the script, so [runner-launch.ts](packages/subprocess/subprocess-local/src/runner-launch.ts) passes another one.
- **Missing Node features:** Bun has no `module.registerHooks` and lacks debugger methods. On `master` the Node inspector and its Slots tab are therefore off in `cordis.bun.patch.yml`. On `privacy` the inspector works through [bun-session.ts](packages/experimental/inspector/src/worker/realms/host/bun-session.ts).
- **A crash during top-level `await` skips `exit` handlers.** While the `await` of the entry file is pending, Bun 1.5.0 ends the process on an uncaught exception or rejection without running them; Node runs them. dsh is not affected, because its crash handlers call `process.exit`. Two tests in `process-exit.spec.ts` have no such handlers and fail for this reason, on `master` too.
- **Decorators:** the port accepts legacy decorator signatures in `vendor/cordis`. Whether Bun 1.5 still needs this is unknown, and [vendor/README.md](vendor/README.md) does not list the change.
- **Upstream merges have dropped Bun changes** several times: build scripts, `bun` exports, imports and the tolerance for a missing manifest. After a merge, compare `package.json` scripts and exports, and run `test:clean-binary` and `test:external-plugins`.
- **CommonJS exports differ between runtimes.** Node exposes `rrule` only as a default export, while Bun loads its ES module. [rrule.ts](packages/util/time/src/rrule.ts) accepts both.
- **Package files inside the executable** need `embeddedFile()`, and native addons need a literal `require()`. See [AGENTS.md](AGENTS.md#tagging--release-pipeline).
- **Other pitfalls** with Bun as package manager, test runner and plugin reloader are in [Fork gotchas](AGENTS.md#fork-gotchas).

## Open work

- Measure startup with a bytecode order file and a cold disk cache, which needs `sudo purge` on macOS. Do not commit order files.
- Confirm the Windows desktop app after the `web-dist` removal: its install manifest now comes from `binaries/package.json`.

## How to measure

1. Build each variant with `bun run build:binary:prebuilt` and copy it to its own folder as `dist/dsh-bun`.
2. Run `bun <repository>/scripts/benchmark.ts --rounds 1` in each folder in turn, on an idle machine. Repeat for at least five rounds, or ten when the difference is near 5%.
3. Compare medians and ranges. Treat overlapping ranges as no result, or compare the variants within each round over more rounds. For memory on macOS, also compare `footprint -p <pid>`: RSS counts pages of the executable that the operating system can reclaim.
4. Run `bun run test:clean-binary` and `bun run test:external-plugins` before adopting a flag.

## Commit record

These 160 commits, from the first port to 2026-12-27, concern Bun. Another 121 fork commits in the same period do not and are left out, as are upstream DeepSeek commits. The authors are evinelias, Marcel W. Wysocki (`M. Wysocki`), whit3rabbit and the `github-actions[bot]` sync job. Status was read from the code at `a064830a5f`, not tested commit by commit. Add a row when a commit changes how the fork uses, builds with or works around Bun.

| Commit | Date | Author | What changed | Why | Status |
|---|---|---|---|---|---|
| `6155988b96` | 2026-10-16 | evinelias | Initial port. `bun.lock` and package.json `workspaces` replace pnpm's files; `bun` export condition to TypeScript sources; `Bun.Transpiler` for PTC; Elysia (`aot: false`) mounted behind the `node:http` routes with CORS for any origin; Node loader hooks and HMR made optional; `[native code]` checks relaxed; legacy decorator signatures accepted in vendor/cordis and typert; loader fallback that scans node_modules, including the working directory; `BUN_BE_BUN`; Tauri shell and sidecar; `build:binary` without flags | Run without Node, pnpm and Electron | Core still in effect. CORS removed by `62f4f6dbed`. Working-directory lookups removed by `550724ada3`. Reload replaced by `b4b1fddc41`. Hard-coded versions removed by `789f0336bf` and `0eeb00990b` |
| `2623675632` | 2026-10-16 | evinelias | Disables the pnpm pre-push hook in lefthook | Obsolete without pnpm | Changed by `19f44ef0e0`, which moved the hooks to Bun |
| `f3064be312` | 2026-10-16 | evinelias | release.yml for four targets; `BUN_TARGET` cross-compilation; `bun-version: latest` | Release binaries | In effect. `latest` replaced by a pin in `ce788b2a39` |
| `acb98a5758` | 2026-10-16 | evinelias | scripts/build-client-packages.ts; cosmokit and dsh-brand inlined; `bun` condition for client bundles; package lookup in cwd and execDir | Client bundles failed to load | Script in effect. Condition lost and restored by `7179243335`. cwd lookup removed by `550724ada3` |
| `98f2ddf00b` | 2026-10-16 | evinelias | `createRequire` fallback for plugin metadata; presets in the registry; the executable acts as package manager; Bun is the default package manager | Metadata and installs failed under Bun | In effect. The working directory was removed as a base by `550724ada3` |
| `c04dd2fb0c` | 2026-10-16 | evinelias | Tolerant `customSkillDirs` in the cordis preset | Preset failed without package files | Replaced by `73e3a51476` |
| `be147a6ad4` | 2026-10-16 | evinelias | `bun` condition on all subpath exports; repository guards on upstream workflows; bun-ci.yml | CI resolved unbuilt output | Exports and guards in effect. bun-ci.yml replaced by `c2f081422f` |
| `aaa42bcc04` | 2026-10-16 | evinelias | Removes duplicate `if` keys in guarded workflows | Invalid YAML | In effect |
| `b8aa66749c` | 2026-10-16 | evinelias | builtin-bundles.ts embeds bundle YAML through `type: 'text'` imports, with hard-coded versions | The executable has no bundle files | Embedding in effect. Versions changed by `789f0336bf`; optional bundles added by `ec68478036` |
| `c3295501df` | 2026-10-16 | evinelias | Copies client plugins to web-dist/client-plugins beside the executable | Client plugins returned 404 | Copy removed by `26eaf32422`, after `ec3c6e8579` embedded the files. Lookups beside the executable remain |
| `e6ab1318d9` | 2026-10-16 | evinelias | Generates TypeRT before client builds; rejects unbundled `/remote` requires | Broken browser bundles | In effect |
| `c2f081422f` | 2026-10-16 | evinelias | v0.1.1; ci.yml replaced by a Bun CI; scripts/benchmark.ts | Bun-first scripts, measured numbers | In effect; benchmark rewritten by `1a1c6e9019` and `925a376baf` |
| `f16479de77` | 2026-10-16 | evinelias | Embeds `/typert` manifests; gateway strips comments and finds inherited methods; PowerShell folder picker | RPC and the Windows picker failed in the executable | In effect. The manifests were registered but not used until `9d026a27f5` |
| `9ace91b2ff` | 2026-10-16 | evinelias | Generates TypeRT before the binary and sidecar builds | Missing manifests | In effect through build:client |
| `ffe156bb6b` | 2026-10-16 | evinelias | Declares every built-in plugin in apps/cli/package.json | The bundler could not resolve them | In effect |
| `0ea9dbaacd` | 2026-10-16 | evinelias | Gateway takes the parameter list from the last parentheses before the body | Transpiled computed and decorated methods did not parse | In effect (packages/api/gateway/src/index.ts, `header.lastIndexOf(')')`) |
| `26b4bbe114` | 2026-10-16 | evinelias | Tolerates a missing install anchor; copies package.json into web-dist | ENOENT in packaged builds | Tolerance lost in `d8803cfe21` and restored by `9d026a27f5`. The copy moved to binaries/package.json in `26eaf32422` |
| `089897d215` | 2026-10-16 | evinelias | `bun:ffi` for ReplaceFileW, file security, MoveFileExW and semaphores; stand-in results when neither FFI loads; IFileOpenDialog through PowerShell | koffi did not load in the executable | In effect, stand-ins included |
| `fb76f54d6b` | 2026-10-16 | evinelias | Skips the koffi picker worker under Bun | The worker cannot start from the executable | In effect |
| `3d38f2a487` | 2026-10-16 | evinelias | v0.2.0; gateway skips a `[...]` prefix; verify-plugins.ts; verify-clean-binary.ts; three-system CI matrix; schemastery in new profiles; Bun 1.3.5 recorded | Release checks | In effect; later extended |
| `8f5f7a8ba5` | 2026-10-16 | evinelias | Web build in CI; clean-binary check accepts a 404 page | Page missing on CI | The 404 tolerance was removed by `ec3c6e8579` |
| `018efe8dab` | 2026-10-16 | evinelias | DSH_DESKTOP and `desktop=1`; OAuth opens the browser; Windows sidecar copies under three names | Desktop sign-in and sidecar lookup | In effect. OAuth handling unconfirmed |
| `b533f7fc6e` | 2026-10-16 | evinelias | Skips cpSync when source and target are the same file | EINVAL in CI | In effect |
| `e5baeeb270` | 2026-10-16 | evinelias | Applies plugin changes live without HMR | No reload on Bun | Removed by `0350983a7c`; the need is met by `b4b1fddc41` |
| `3079e20238` | 2026-10-16 | evinelias | `ensurePackageRootIndices` writes index.js and index.mjs into installed packages | The executable does not read a package's `exports` or `main` | In effect; extended by `f4b931528d`. Only in the executable since `5c49cb8c3b` |
| `c85677605b` | 2026-10-17 | evinelias | Ships ripgrep; sets `process.pkg = {}`; `isKoffiAvailable`; runs Windows commands without the sandbox when koffi is missing | Features failed in the executable | ripgrep lookup replaced by `6dedc753de`. Marker limited to standalone executables by `a01bafbe22`. Unsandboxed fallback removed by `497e01cd61` |
| `d910f2c84c` | 2026-10-17 | evinelias | `--minify` (about 14 MB); `Bun.gc(true)` 1.5 s after start in the web server and in web-app; lazy built-in importers | Disk size and idle memory | `--minify` removed by `536c877539`. Both GC calls in effect. Lazy importers narrowed by `6e278c2066` |
| `1987cf5b66` | 2026-10-17 | evinelias | SetProcessWorkingSetSize in the web server and web-app; `MIMALLOC_PURGE_DELAY=0` in the CLI and shell; optional UPX through `COMPRESS_BINARY=1` | Idle working set under 30 MB on Windows | Trim in effect in both places (types fixed by `0350983a7c` and `e2bf809bf4`). MIMALLOC in effect. UPX removed by `26eaf32422` |
| `885a784f99` | 2026-10-17 | evinelias | Registry generated in build:binary; benchmark wording | CI had no current registry | In effect (build:binary:prebuilt) |
| `5c84587967` | 2026-10-17 | evinelias | Throughput test in the benchmark | Measurement | Replaced by `1a1c6e9019` |
| `bd406d3d88` | 2026-10-17 | evinelias | README comparison with upstream | Documentation | Replaced by `1a1c6e9019` and `0b0994a29f` |
| `01d1ccb15a` | 2026-10-17 | evinelias | Imports INSTALL_ANCHOR in runPlugin | ReferenceError in `dsh plugin` | In effect |
| `536c877539` | 2026-10-17 | evinelias | Removes `--minify` | Renamed parameters broke RPC and hung the UI | In effect; whitespace and syntax minification added later by `26eaf32422` |
| `9a98d29ff8` | 2026-10-21 | M. Wysocki | Merge rc.2: keeps the Bun build scripts, moves patches into package.json, deletes pnpm-lock.yaml | Upstream sync | In effect, later merged over |
| `7faa3dc05a` | 2026-10-21 | M. Wysocki | `Bun.plugin` shares embedded modules with plugins on disk (BUILTIN_MODULES); external-plugins test; `@types/bun` ^1.4.3 | Plugins got second copies of host classes | In effect |
| `385355c72e` | 2026-10-22 | evinelias | AGENTS rule 6 and a clean-binary check against `--minify` | Prevent a repeat | In effect, narrowed by `26eaf32422` |
| `d0d5ba9f1c` | 2026-10-22 | evinelias | Deletes profile copies of built-in packages at start | Peer dependencies shadowed built-ins | In effect, executable only |
| `f5596a0d1d` | 2026-10-26 | evinelias | Merge rc.3: `bun` condition in Vite, loader and web server resolutions | Upstream sync | In effect. Dropped the withFileLock import that apps/cli/src/plugin.ts still used, restored by `e2bf809bf4` |
| `4f949e58db` | 2026-10-26 | evinelias | `patchedDependencies` in Bun's form; lockfile | Bun ignores pnpm's setting | In effect |
| `963348ee43` | 2026-10-26 | evinelias | Regenerates the plugin registry | New bundles | Regenerated many times since |
| `1de9cdd4a7` | 2026-10-26 | evinelias | cua build falls back to src | Declarations are not prebuilt under Bun | In effect |
| `3930a90596` | 2026-10-26 | evinelias | Regenerates the plugin registry | Sidecar build output | Regenerated since |
| `b5ede525ba` | 2026-10-24 | M. Wysocki | package-native-system.ts ships the flock addon; compiled builds resolve from process.execPath; first `bun test` | Session locks failed in the executable | In effect |
| `f4b931528d` | 2026-10-24 | M. Wysocki | Creates links for subpath and wildcard exports | External plugins with subpaths failed | In effect; links replaced by modules in Windows archives (`57643f9361`) |
| `5b3e7aae40` | 2026-10-24 | M. Wysocki | Ships node-pty, koffi, xterm and sharp; `createLazyRequire`; node-pty stream that retries on EAGAIN; package-builtin-assets.ts | Lazy dependencies were missing; Bun closed the PTY on EAGAIN | In effect. xterm embedded by `26eaf32422`; koffi embedded on Windows by `490729646e` |
| `47fd3f8f3a` | 2026-10-24 | M. Wysocki | Handles DSH_SUBPROCESS_RUNNER before argument parsing | The executable started the CLI in place of its runner | In effect |
| `3a89ae13a6` | 2026-10-24 | M. Wysocki | build:client in build:binary | Missing client bundles | In effect |
| `179e9e40e8` | 2026-10-29 | M. Wysocki | Imports upstream 0.2.2-alpha.2 as an ordinary commit | Upstream sync | Dropped Bun scripts, restored by `7fceaed5f6` |
| `7fceaed5f6` | 2026-10-30 | M. Wysocki | Restores build:web, test:plugins and test:clean-binary | Lost in the import | In effect |
| `0e8f964aab` | 2026-11-04 | M. Wysocki | Merge alpha.3: PTC transpiler with dead-code elimination off; HMR note; patches moved to package.json | The old shim dropped a trailing expression, so results were empty | In effect. The separate `per-call` handling went with `59e8b1a568` |
| `650df478ba` | 2026-11-06 | evinelias | Merge 0.2.2-rc.1: drops pnpm-only manifest parts | Upstream sync | Dropped build:sidecar, restored by `1ae35f5a36` |
| `dd20447c92` | 2026-11-06 | evinelias | bun.lock after the merge | Lockfile | Superseded |
| `1d5745e8a2` | 2026-11-06 | evinelias | PTC vm-modules uses `import.meta.resolve` without `registerHooks` | Bun lacks registerHooks | In effect |
| `1ae35f5a36` | 2026-11-06 | evinelias | Restores build:sidecar | Lost in the merge | In effect |
| `cd5eb8af4d` | 2026-11-06 | evinelias | Numeric desktop version | MSI and RPM reject prerelease suffixes | In effect |
| `fb292d5cf2` | 2026-11-15 | evinelias | `engines.bun` >=1.4.0; Elysia ^1.4.32; Tauri 2.12.5; optional `BUN_AOT=1`, which meant `--bytecode` | Upgrade and faster startup | Bun raised by `ce788b2a39`. The option was replaced by default bytecode in `19f44ef0e0` |
| `d8803cfe21` | 2026-11-15 | evinelias | Merge rc.3: GC and working-set trim kept in web-app; stripper, ripgrep and loader resolutions | Upstream sync | In effect; the ripgrep lookup in the working directory was removed by `550724ada3`. Dropped `bun` exports, and the missing-manifest tolerance in one of two places |
| `0350983a7c` | 2026-11-15 | evinelias | Restores `bun` exports and the client build; corrects FFI types; removes live mount | Lost in the merge | In effect |
| `abed21aaed` | 2026-11-15 | evinelias | Builds static client packages; Vite aliases | Web shell could not resolve them | In effect |
| `7179243335` | 2026-11-15 | evinelias | Restores the `bun` condition in the client build; wider require check | Lost in the merge | In effect |
| `b9aa4d5ffc` | 2026-11-18 | evinelias | `--format=esm` with `--bytecode` | Top-level await; bytecode defaults to CommonJS (issue 15) | In effect |
| `9cc9e9341f` | 2026-11-18 | evinelias | Merge rc.4: loader and PTC resolutions | Upstream sync | In effect |
| `4a6997a9be` | 2026-11-18 | evinelias | Workspace, registry and PTC clean-up; Bun 1.4.4 recorded | After rc.4 | Superseded by later merges |
| `daa7241683` | 2026-11-18 | evinelias | Tolerant `customSkillDirs` in the standard preset | Preset threw in the executable | Replaced by `73e3a51476` |
| `68cc0cf087` | 2026-11-18 | evinelias | The shell prefers `dsh-bun` over the triple name | Tauri renames the sidecar on install | In effect |
| `789f0336bf` | 2026-11-24 | M. Wysocki | Versions imported from manifests at build time | Hard-coded versions were wrong | In effect |
| `ea3b5e2730` | 2026-11-24 | M. Wysocki | CI builds packages before the web page | The web build reads lib/ | In effect |
| `9a5262a0bb` | 2026-11-24 | M. Wysocki | Skips pnpm-only jobs; dependabot setting | They cannot pass on the fork | In effect; more guards in `fabf6000d4` and `5408326563` |
| `48caa24fee` | 2026-11-24 | M. Wysocki | Merge 0.2.3-alpha.2: keeps the Bun CI and scripts | Upstream sync | In effect |
| `a60f2309e9` | 2026-11-24 | M. Wysocki | `bun` exports, lockfile and registry for new packages | After the merge | In effect; automated by `86fc18599d` |
| `3f34b1d517` | 2026-12-06 | M. Wysocki | Merge 0.2.3-alpha.4, 64 files resolved by hand | Upstream sync | In effect, later merged over |
| `ce788b2a39` | 2026-12-21 | whit3rabbit | Pins Bun 1.5.0 in CI and releases; `engines.bun` >=1.5.0; `@types/bun` ^1.5.0; restores dsh-mcp-client | Reproducible builds | In effect |
| `f87f3c85b1` | 2026-12-21 | whit3rabbit | upstream-sync.yml, with a Bun release check | Automation | In effect, extended by `86fc18599d` |
| `02a9ed443f` | 2026-12-21 | whit3rabbit | Merge 0.3.0-rc.4: embeds the new preset patches | Upstream sync | In effect; its fallback versions were removed by `0eeb00990b` |
| `86fc18599d` | 2026-12-21 | whit3rabbit | Automatic Bun upgrade pull requests; release port script; version-gated releases tagged with the Bun version | Automation | In effect. Extended by `78891c3bb9`, `86106e958c` and `a43e18f07f` |
| `d2d9e39ba0` | 2026-12-21 | whit3rabbit | AGENTS.md section on CI and releases | Documentation | In effect, extended |
| `9d026a27f5` | 2026-12-22 | whit3rabbit | TypeRT loader uses the embedded manifests; tolerates a missing manifest again | Bun renames colliding parameters even without `--minify` (`options` became `options2`), so the Plugins page failed | In effect. It is the main protection for RPC names |
| `e2bf809bf4` | 2026-12-22 | whit3rabbit | Reads embedded bundles; restores withFileLock; Vitest loads YAML text as Bun does; FFI type fix | Merge losses, embedded bundles reported as broken | In effect |
| `62f4f6dbed` | 2026-12-22 | whit3rabbit | Removes `@elysiajs/cors`, reflected origins and the OPTIONS shortcut | The port granted every origin access with credentials | In effect |
| `6e278c2066` | 2026-12-22 | whit3rabbit | Loader returns `cordis:` built-ins without calling them | `d910f2c84c` called plugins that are arrow functions | In effect |
| `19f44ef0e0` | 2026-12-22 | whit3rabbit | compile-binary.ts: bytecode by default, ESM, no dotenv or bunfig loading; `bun check` with a baseline; `bun lint`; frozen lockfile; removes BUN_AOT | Bun 1.5 features; files in the working directory could run code | In effect |
| `ebb382776e` | 2026-12-22 | whit3rabbit | macOS resource paths; cookie reload; release:macos | The packaged app opened a 404 page | In effect; web page paths no longer needed after `26eaf32422` |
| `8dfca51922` | 2026-12-22 | whit3rabbit | Registry generated as .js with a hand-written .d.ts | tsc compiled plugins into src | In effect |
| `ec3c6e8579` | 2026-12-22 | whit3rabbit | Embeds the web UI through `--asset` (187 to 225 MB); content-hash build id; clean-binary runs a lone copy | The executable needed files beside it | In effect; stored as Zstandard by `26eaf32422` |
| `1a1c6e9019` | 2026-12-22 | whit3rabbit | Benchmark rewritten; Bun 1.5.0 results | Comparable figures | In effect; README figures replaced by `0b0994a29f` |
| `48fdbd18db` | 2026-12-22 | whit3rabbit | Packages built once in CI; bundlers run under Bun (`--bun`); type-check cache; `Bun.diff` | Speed | In effect |
| `db98a4e4af` | 2026-12-22 | whit3rabbit | `bun run lint` generates TypeRT first; `tsc -b` no longer writes into src | `bun lint` failed | In effect |
| `ed23671d6a` | 2026-12-22 | whit3rabbit | Restores an assertion that `bun lint` calls redundant | The TypeRT analyzer needs it (TS2321) | In effect |
| `06657e219c` | 2026-12-22 | whit3rabbit | AGENTS.md fork gotchas | Documentation | In effect |
| `269698dfa8` | 2026-12-22 | whit3rabbit | Handles protocol errors on refused WebSockets | A malformed frame ended the process. The message does not name Bun | In effect |
| `a7fe7b2dfd` | 2026-12-22 | whit3rabbit | bun-registry.ts reads Bun's registry settings (`Bun.TOML`); `--registry` | Bun ignores pnpm flags without an error | In effect |
| `b0c20a2db6` | 2026-12-22 | whit3rabbit | `bun test ./...` for tests in .github | Bun skips dot directories without `./` | In effect |
| `6dedc753de` | 2026-12-22 | whit3rabbit | ripgrep for the target architecture; `release:macos --intel` | Intel builds shipped an arm64 rg | In effect |
| `9a160fcd2e` | 2026-12-23 | whit3rabbit | Docker images; Linux runtime archive; `bun` and `bunx` wrappers that set BUN_BE_BUN | Server use without a separate Bun | In effect. Since `e6e7577320` the slim image contains `bubblewrap` |
| `3f9ab85380` | 2026-12-23 | whit3rabbit | Native modules beside the sidecar; macOS entitlements; NODE_PATH on Linux; mock model on `Bun.serve` | The desktop app could not send a message | In effect |
| `7753c7f889` | 2026-12-23 | whit3rabbit | Links open in the default browser | Tauri webview ignored them | In effect |
| `c48dc34b68` | 2026-12-23 | whit3rabbit | Engine exits when stdin closes | Orphaned engine after a crash | In effect |
| `38ff4b518d` | 2026-12-23 | whit3rabbit | docker.yml added to the automatic Bun bump; release lessons | The pin was missing from the list | In effect |
| `a2ffd3895e` | 2026-12-23 | whit3rabbit | Removes musl and other platforms' modules | linuxdeploy failed on musl libraries | In effect, extended to all desktop targets by `26eaf32422` |
| `dcc70129f9` | 2026-12-23 | github-actions[bot] | Automated merge of 0.3.0-rc.5: bun.lock | Upstream sync | Superseded |
| `9e684438a8` | 2026-12-23 | whit3rabbit | benchmark-upstream.ts; Windows results | Compare with Node | In effect |
| `0b0994a29f` | 2026-12-23 | whit3rabbit | README with Windows charts | Documentation | In effect |
| `e07220e0ec` | 2026-12-23 | whit3rabbit | Benchmarks labelled with DSH and Bun versions | Documentation | In effect |
| `5684e24211` | 2026-12-23 | whit3rabbit | macOS CI on hosted Intel runners | ARM64 capacity blocked releases | In effect |
| `6563aed9b0` | 2026-12-23 | whit3rabbit | PTC worker starts from the executable through DSH_PTC_RUNTIME_NODE | No worker file exists on disk | In effect |
| `925a376baf` | 2026-12-23 | whit3rabbit | Benchmark `--rounds`, `--bun`, load limit, balanced order | Compare Bun versions | In effect |
| `15a4151cf0` | 2026-12-23 | whit3rabbit | Windows control pipe opened with `Socket.connect({ fd })` | Bun's constructor opens an inherited pipe for writing only | In effect |
| `4bd48d24c8` | 2026-12-23 | whit3rabbit | PTC check in the installed layout | Coverage | In effect |
| `411ddcae69` | 2026-12-23 | whit3rabbit | Test executable kept outside /tmp | Linux sandbox hides /tmp | In effect |
| `47ab6a5f89` | 2026-12-23 | whit3rabbit | Reports the missing Windows sandbox runner | Known gap | Fixed by `a01bafbe22` |
| `8df8726c8c` | 2026-12-23 | whit3rabbit | Checks that sandboxed commands cannot write outside | Coverage | In effect |
| `a01bafbe22` | 2026-12-23 | whit3rabbit | Executable acts as the Windows ACL runner; uses `Bun.isStandaloneExecutable` | The runner file is not on disk | In effect |
| `3df828e139` | 2026-12-23 | whit3rabbit | Source runner starts without tsx under Bun, with an extra `--` | Bun cannot preload tsx on Windows and drops a `--` after the script | In effect |
| `7da71a670d` | 2026-12-23 | whit3rabbit | Tests for the runner launch | Coverage | In effect |
| `497e01cd61` | 2026-12-23 | whit3rabbit | Refuses Windows commands when koffi is missing | They ran without the sandbox | In effect |
| `d14e6a7357` | 2026-12-23 | whit3rabbit | `flock` through `bun:ffi` | Lone executable had no addon | In effect |
| `0eeb00990b` | 2026-12-23 | whit3rabbit | Real versions through static JSON imports | Stale fallback versions in the executable | In effect |
| `db5f479b63` | 2026-12-23 | whit3rabbit | Does not offer the executable as Node to shells | It is not Node | In effect |
| `d77e79a53a` | 2026-12-23 | whit3rabbit | Documents sandboxing and PTC in the executable | Documentation | In effect |
| `78def3c3d1` | 2026-12-23 | whit3rabbit | `embeddedFile()`; embeds skills and Worker entries | `import.meta.url` does not reach package files | In effect. Now also covers Computer Use and session search |
| `490729646e` | 2026-12-23 | whit3rabbit | Embeds koffi on Windows with a literal `require` | The sandbox needs it without files beside it | In effect |
| `86bf5b4c6a` | 2026-12-23 | whit3rabbit | Documents embedded files and downloads | Documentation | In effect |
| `5408326563` | 2026-12-23 | whit3rabbit | Merge 0.4.0-alpha.1: sync script adds workflow guards | Upstream sync | In effect |
| `ec68478036` | 2026-12-24 | whit3rabbit | Embeds optional add-ons; turns off the Node inspector, Slots tab and local speech recognizer; registry settings | The executable listed no add-ons; Bun lacks the debugger methods | In effect |
| `fabf6000d4` | 2026-12-23 | whit3rabbit | Guards the plugin compatibility publisher; release file names | Ran on the fork | In effect |
| `550724ada3` | 2026-12-24 | whit3rabbit | `--banner` import resolver; removes working-directory lookups for the anchor, loader, client plugins, page and rg; DSH_RG_PATH | Starting in an untrusted repository could run its code | In effect |
| `b4b1fddc41` | 2026-12-24 | whit3rabbit | Plugin reload through `require.cache` and `scanImports`; Bun tests | Upgraded plugins kept running old code | In effect |
| `57dc48f627` | 2026-12-24 | whit3rabbit | ptc preset starts in the executable | It resolved package files | In effect |
| `73e3a51476` | 2026-12-24 | whit3rabbit | standard and cordis presets no longer read the working directory | A repository could replace the skills | In effect |
| `83ac06593f` | 2026-12-25 | whit3rabbit | Runtime archives for macOS and Windows; archive check | The bare executable had no terminals or images | In effect |
| `e7844a61aa` | 2026-12-25 | whit3rabbit | Canonical temporary directory in the clean-binary test | The sandbox refuses redirected roots | In effect |
| `57643f9361` | 2026-12-25 | whit3rabbit | Small modules in place of links in Windows archives | tar in Git for Windows failed | In effect |
| `c5af08b786` | 2026-12-25 | whit3rabbit | Cleanup failure no longer fails the archive check | EBUSY on Windows | In effect |
| `6542b353eb` | 2026-12-25 | whit3rabbit | Project `.env` read only with DSH_PROJECT_ENV=1 | A clone could redirect provider requests | In effect |
| `f0fb7299ae` | 2026-12-27 | whit3rabbit | rrule loads on Node and Bun; two specs made independent of shell and load | Node exposes only a default export | In effect |
| `26eaf32422` | 2026-12-27 | whit3rabbit | Partial minification; Zstandard assets; headers with the first chunk; Elysia skipped without routes; streamed cold archives; embedded xterm; `Bun.Terminal` and `Bun.Image` fallbacks; no second web-dist; removes UPX | Size and overhead (249.3 to 214.4 MB; 3938 to 4213 requests/s) | In effect, not yet on master |
| `d9fb032329` | 2026-12-27 | whit3rabbit | Adds BUN.md | Documentation | In effect, corrected by `62f5bb8ced` |
| `62f5bb8ced` | 2026-12-27 | whit3rabbit | Corrects how the web server uses Elysia | Documentation | In effect |
| `32f73ebe7d` | 2026-12-27 | whit3rabbit | Records the causes of the desktop test failures in BUN.md and AGENTS.md | Two specs do not load because bin.ts reads `Bun` without a check; three expect profiles without schemastery | BUN.md entry removed by `0bc6fc5e37`, which fixed the specs |
| `0bc6fc5e37` | 2026-12-27 | whit3rabbit | bin.ts checks for `Bun` before reading it; the project-manager spec leaves out support packages | Two desktop suites load bin.ts on Node | In effect |
| `5c49cb8c3b` | 2026-12-25 | whit3rabbit | Profile boot writes the generated entry files (index.js, index.mjs, subpaths) only in the executable. Adds linked-package.spec.ts | Bun resolves package `exports` in a source run, and the writes followed links into the linked checkout | In effect. Narrows `3079e20238`. The executable still writes through links (read from the code, not run) |
| `514302eb7b` | 2026-12-25 | whit3rabbit | The shared test launcher starts the CLI source with `bun --no-env-file` instead of Node with tsx. `tsconfigPath` and `sourceImport` stay as ignored options | Node rejects the YAML imports of the CLI, so no snapshot case that starts it could run. The flag matches the executable, which loads no `.env` | In effect. `lib` mode still uses Node. CI does not run these tests |
| `910c39fe1e` | 2026-12-25 | whit3rabbit | Ships the signed macOS Computer Use helper from npm beside the executable; adds `installedModule()`; embeds the skill, and the bridge as a separate module (`EMBEDDED_MODULES`) | The executable looked for the helper inside itself, and programs import the bridge by URL from a second process | In effect, adapted in `59e8b1a568`. The single-file download has no Computer Use, and Windows has the same gap |
| `e6e7577320` | 2026-12-25 | whit3rabbit | Only the Docker part concerns this history: `bubblewrap` in the slim image, with Landlock as the fallback | Full confinement where the container may create namespaces | In effect. Reverses the choice in `9a160fcd2e` to leave it out. The network and read rules apply to any runtime |
| `d12ebcca0e` | 2026-12-25 | whit3rabbit | New browser-cdp package. Waits for the `spawn` event before it uses the child's extra pipes | Bun has no pipes to offer until the process exists, and reports a missing program only through an event (code comment) | In effect. The only Bun-specific code in the browser-cdp commits; they use no `Bun.*` or `bun:` API |
| `ffc2e27fa3` | 2026-12-25 | whit3rabbit | The built-in browser is an optional add-on inside the executable, switched off | Product feature | In effect. The browser itself is not embedded: it drives an installed Chromium |
| `59e8b1a568` | 2026-12-26 | whit3rabbit | Merge of upstream 0.4.0-alpha.2 with conflicts resolved by hand. Embeds the SQL files of the new session search; adds missing `bun` exports; keeps the Bun code in PTC, Computer Use and the Windows sandbox | Upstream sync; the commit has no message body | In effect. Upstream removed the PTC `per-call` and `vm-script` modes |
| `a43e18f07f` | 2026-12-26 | whit3rabbit | The port script warns about workflows that call another repository | GitHub loads the called file before it evaluates `if`, so the upstream-only guard does not help | In effect |
| `a43ff49eee` | 2026-12-26 | whit3rabbit | Merge of upstream 0.4.0-rc.1. The only source conflict was the scripts in package.json, where the fork's list was kept | Upstream sync; the commit has no message body | In effect. Lost no Bun change |
| `7028a93f7b` | 2026-12-26 | whit3rabbit | `test:clean-binary` repeats the session search for up to 30 seconds | A search returns only what is indexed so far, so a slow machine needs more than one (code comment) | In effect |
| `78891c3bb9` | 2026-12-26 | whit3rabbit | The port script sets packages that only the fork has to the ported version; runs only as the main module | A merge updates only packages that upstream has, and the workspace check requires one version | In effect |
| `86106e958c` | 2026-12-26 | whit3rabbit | `--align-versions`; the `sync-privacy` job installs Bun and runs it | Same problem for packages that only `privacy` has | In effect. The new Bun pin is in a file that the automatic Bun upgrade already edits |
| `4c7fa4fb76` | 2026-12-26 | whit3rabbit | The desktop window can start another engine from a launch file; releases also contain the window alone, as `dsh-desktop-<target>` | A product with its own engine could not use the window | In effect. Without a launch file it starts the Bun sidecar as before |
| `4f4fe88e01` | 2026-12-26 | whit3rabbit | The desktop window asks for a fixed port per product instead of port 0; macOS page dialogs; no throttling when hidden; page receives dropped files | A new port at every start lost the page's storage; WebKit suspended a hidden page; wry has no `confirm()` | In effect. A taken port falls back to 0 |
| `361fc43584` | 2026-12-27 | whit3rabbit | Program lookups ignore PATH entries inside the opened repository; new trusted-path package. For Bun: the package manager and its git get the filtered PATH | A repository's own `git` or `bwrap` could run | In effect. A source run starts `bun` by name, the executable starts itself by path |
| `59c980c437` | 2026-12-27 | whit3rabbit | The opener that runs under Bun starts the system's program by absolute path with a filtered PATH | It ran `open`, `xdg-open` or `cmd.exe` by bare name with the login token in the arguments | In effect, extended by `601d58b4ed`. The comment names only the executable, but the condition covers every Bun run |
| `601d58b4ed` | 2026-12-27 | whit3rabbit | The opener and its PATH also ignore the home directory | A confined command could write .local/bin/xdg-open in the home directory | In effect |
| `2fa23b3703` | 2026-12-27 | whit3rabbit | Docker images open /workspace as the first project and warn when Docker Desktop for Mac shares it | Not stated in the message; a comment says that Landlock refuses even reading on that file system | In effect, warning reworded by `990de22b23` |
| `54141d8c89` | 2026-12-27 | whit3rabbit | No Mac warning when the sandbox is turned off; Kubernetes notes | Not stated | In effect |
| `990de22b23` | 2026-12-27 | whit3rabbit | The browser image no longer advises turning seccomp off | Its Chromium has no sandbox of its own (code comment) | In effect |
| `1b49aa476e` | 2026-12-30 | whit3rabbit | Merge of upstream 0.4.1-alpha.1 with conflicts resolved by hand. The Creator preset is gone, so the executable no longer embeds it; plugin reload reads `fiber.isReady` | Upstream sync | In effect. Lost no Bun change |
| `f822ac817b` | 2026-12-30 | whit3rabbit | In the Linux sandbox the executable keeps its own directory under /tmp readable; the port script merges conflicted manifests by key and item | Upstream finds the AppImage directory through the path of a module on disk, and the executable has none. The script used to drop what the fork had added to a conflicted package.json | In effect. Covered by a unit test of the arguments, not by a run from an AppImage |
| `3aed9186a7` | 2027-01-01 | whit3rabbit | Merge of upstream 0.4.1-alpha.2 with conflicts resolved by hand. The `bun:ffi` code of the Session lock moves with the lock to `packages/util/file-lock`, and on Windows the lock no longer reports success when neither library loads | Upstream sync | In effect. Lost no Bun change |
