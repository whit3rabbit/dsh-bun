# AGENTS.md — Official DeepSeek Harness Fork (Bun + Elysia + Tauri v2)

## Mission
We are converting a direct clone/fork of `https://github.com/deepseek-ai/deepseek-harness.git` to run 100% natively on **Bun + Elysia + Tauri v2**, completely eliminating Node.js, pnpm, and Electron.

## Strict Engineering Rules
1. **DO NOT invent a fake agent harness from scratch.** Work directly inside the cloned `deepseek-harness` repository structure and its real packages.
2. **Keep the Upstream Cordis Kernel & Official Web UI Intact:**
   - Do not break the upstream `cordis` context (`ctx`) or plugin interfaces—all existing `dsh` packages and the official Web UI must continue to work seamlessly.
3. **Eliminate Node.js & pnpm:**
   - Convert workspace management from `pnpm-workspace.yaml` to Bun workspaces (`package.json` `"workspaces"`).
   - Fix any malformed upstream `package.json` files (such as duplicate keys in `packages/host/apiproxy/package.json` or `python/sdk-runtime/package.json`) so `bun install` succeeds cleanly.
   - Replace Node-only APIs (`node:module.stripTypeScriptTypes` in `code-runtime-worker-thread`, Node ESM loader hooks in `profile-boot`) with Bun-native equivalents (`new Bun.Transpiler({ loader: "ts" })`).
4. **Replace Node HTTP Host with Elysia:**
   - Replace the Node HTTP/WebSocket host server with **Elysia** running on Bun (`Bun.serve` / Elysia routes & WebSockets), wiring it directly into the existing Cordis `ctx` service registration so upstream plugins and the official Web UI work without knowing the underlying server changed.
5. **Remove Electron & Replace with Tauri v2 Sidecar:**
   - Strip out any Electron packaging/dependencies.
   - Compile the Bun + Elysia CLI/host entrypoint into a standalone executable via `bun build --compile`. `scripts/compile-binary.ts` owns the flags for both the CLI and the sidecar: bytecode for faster startup, and no automatic `bunfig.toml` or `.env*` loading, because either file in the working directory could otherwise run code in or reconfigure the executable. Its `--banner` keeps imports the executable does not embed from resolving in the working directory; never look up code there yourself. Do not add `--trim` or `--aot`: both drop the Bun command line that `BUN_BE_BUN=1` plugin installs need. `scripts/embedded-web.ts` selects the built web UI files the executable embeds, so compile only after `build:client` and `build:web`.
   - Wrap the official Web UI and the compiled Bun binary inside a lightweight Tauri v2 shell (`src-tauri`) using `bundle.externalBin`.
6. **Strict Prohibition on `--minify` for Binary Builds:**
   - NEVER add `--minify`, `--minify-identifiers` or `--minify-restructure` to `bun build --compile` in `package.json`, `scripts/compile-binary.ts`, `scripts/build-sidecar.ts`, or CI release workflows. `scripts/compile-binary.ts` passes only `--minify-whitespace` and `--minify-syntax`, which rename nothing; step 1 of `test:clean-binary` rejects the others.
   - *Reason:* Upstream Cordis and the Typert RPC Gateway use runtime parameter reflection (`Function.prototype.toString()`) to extract method argument names (e.g. across `SettingsController`, `AccountController`, `TerminalController`). Minifying mangles argument names into single characters (`e`, `t`), breaking RPC parameter binding and causing the UI to hang indefinitely on "Loading settings...".

## Fork Branches, CI & Release Automation

### Branch Topology & Privacy Branch
- **`master`** (default branch): clean upstream-aligned Bun + Elysia + Tauri v2 branch tracking `deepseek-ai/deepseek-harness` and `evinelias/dsh-bun`. Keep `master` free of telemetry-removal edits.
- **`privacy`**: branched off `master`, carrying the barebones zero-callout privacy posture (no outbound callouts to DeepSeek, `.cn` domains, Chinese mirrors/CDNs, or third-party endpoints by default; all disabled features remain opt-in via user patch overlays or on-demand plugin installs). Land shared fork changes (docs, CI, Bun upgrades, upstream ports) on `master` first, then merge `master` into `privacy`.
- **Additive privacy overlays:** keep upstream `cordis.patch.yml` files untouched; place privacy overrides in `cordis.privacy.patch.yml` listed last in each bundle's `dsh.bundle.patch` so user profile/home/`--patch` overlays still take precedence:
  - `packages/bundle/base/cordis.privacy.patch.yml` disables `deepseek-llm-api-extensions`, `session-log-deepseek`, `plugin-package-inventory-deepseek`, `session-telemetry-otel`, `otel`, `deepseek-account`, `deepseek-auth`, `llm-deepseek`, `llm-deepseek-account`, `web-search-deepseek`, `web-deepseek-api`, and `upstream-skills`; clears `plugin-manager` `fallbackRegistries` and `detailNpmFileSources`; empties `auxiliary-model` `candidates`, whose defaults are DeepSeek routes; and configures `llm-pi-ai` `excludedCatalogProviders` to hide DeepSeek and China-hosted providers from the default catalog (repeat a change to that list in `sdk-minimal`).
  - `packages/bundle/web-app/cordis.privacy.patch.yml` disables `desktop-product-telemetry`, `product-analytics`, `ui-settings-account`, `ui-account-notifications`, `deepseek-account-notifications`, `deepseek-chat-import`, `ui-settings-session-log`, `plugin-recommendations`, `client-ui-plugin-recommendations`, and `ui-settings-models`; sets `ui-plugin-manager` `config.registryProbeEnabled: false`; and mounts `ui-settings-endpoints`, a vendor-neutral Models page that replaces the official one (enable only one of the two).
  - `packages/bundle/sdk-minimal/cordis.privacy.patch.yml` disables the standalone telemetry rows.
  - `packages/bundle/sdk-minimal/cordis.privacy.patch.yml` also swaps `llm-deepseek` for `llm-pi-ai`; `packages/bundle/acp-app/cordis.privacy.patch.yml` clears the pinned DeepSeek route; `packages/bundle/sdk-app/cordis.privacy.patch.yml` disables `plugin-recommendations`.
  - `packages/bundle/base/cordis.privacy.patch.yml` also mounts `web-search-keyless` and selects its `duckduckgo` provider, with Parallel, Exa, Firecrawl, Keenable, and Tavily as rotating fallbacks; queries leave the machine only when a search runs.
  - Preset personas are the exception: edit `presets/*.patch.yml` in place, because an overlay replaces a preset row's entire config.
  - `apps/desktop-host/cordis.privacy.patch.yml` disables `remote-config` (allowlisted for `@deepseek-ai/dsh-desktop-host` in `scripts/check-workspace-constraints.ts`).
- **Compiled binary embedding & excluded assets:** `packages/boot/app-boot/src/builtin-bundles.ts` embeds the `base` and `web-app` privacy patch layers and every bundle in `OPTIONAL_BUNDLES`, all switched off. `scripts/embedded-bundles.ts` generates their data (`optional-bundles.generated.ts`) before each compile; if one reads package files at run time, embed those files too, and step 7 of `test:clean-binary` fails when an add-on does not start. Starting is not enough for one that launches a helper process: the executable has no package files to run. `scripts/excluded-assets.ts`, used by `package-builtin-assets.ts`, omits `ON_DEMAND_BUNDLES`, `CONNECTOR_BUNDLES`, `vendor/im/`, `packages/connector/` (except `cli-account`), and external-calling experimental packages from `dist/node_modules/`.
- **Fork additions to upstream bundles:** put them in `cordis.bun.patch.yml` beside the untouched `cordis.patch.yml`, listed after it and before any `cordis.privacy.patch.yml` in `dsh.bundle.patch`, and embed that file in `builtin-bundles.ts`.
- **Outbound checks:** the overlays are a denylist, so new upstream plugins are on by default. After an upstream sync, run `bun run test:enabled-plugins` (no build): it fails on each enabled plugin or vendor reference missing from `scripts/enabled-plugins.baseline.json`. Check what a new entry contacts before accepting it with `--update`. Then run `bun run test:no-callouts` (needs `build:binary`). Keep `bunfig.toml` `auto = "disable"`.
- **On-demand bundles:** external/China/DeepSeek optional bundles (`voice-input-bundle`, `read-aloud-bundle`, `cot-translation-bundle`, `client-ui-connectors`, `client-ui-exec-host`, `liveshare`, `forge-bundle`) live in `ON_DEMAND_BUNDLES` rather than `OPTIONAL_BUNDLES` / `apps/cli/package.json`. The plugins of `forge-bundle` are compiled in through `extraPlugins` in `scripts/generate-builtin-registry.ts`, for a plugin that mounts them; no shipped profile may name them. So is `dsh-client-ui-worktree`, which only `forge-bundle` names.
- **Outbound headers & defaults:** `packages/llm/llm/src/attribution.ts` uses a neutral `agent-client/<version>` identity with no repository URL; `apps/cli/src/profile-boot.ts` does not inject `dsh-profile/<profile>` into `DSH_USER_AGENT_SUFFIX`; `packages/llm/llm-pi-ai/src/discovery.ts` omits `http-referer` and `x-title` for OpenRouter; `packages/llm/llm-deepseek/src/adapter.ts` omits all `x-deepseek-harness-*` headers (including `x-deepseek-harness-compact`); `web-fetch-http`, `web-search-deepseek`, and `web-deepseek-api` use `agent-client/1.0`; and `web-deepseek-api` defaults `sendOriginalQuestion` to `false`.

### CI & Automated Upstream Sync
- **Main CI (`.github/workflows/ci.yml`):** triggers on `push` (`main`, `master`, `privacy`), `pull_request`, and `workflow_dispatch`; sets `DSH_TELEMETRY_DISABLED: '1'` and pins `bun-version`. Hosted on `ubuntu-latest`, `windows-latest` and `macos-15-intel`. Its job `Official Build` runs `bun run build` on Linux only. Repeat these steps locally on Apple silicon.
  - `bun install --frozen-lockfile` → `bun run test:plugins` → `bun run test:enabled-plugins` (`privacy` only, Linux only) → `bun run build:client` (also generates the TypeRT sources) → `bun run check:types` (Linux only) → `bun run build:web` → `bun run build:binary:prebuilt` → `bun run test:external-plugins` → `bun run test:clean-binary` → `bun run test:no-callouts` (`privacy` only).
- **Upstream workflows:** inherited DeepSeek workflows in `.github/workflows/` are guarded by `github.repository == 'deepseek-ai/deepseek-harness'` and skip on this fork.
  - **Exceptions:** some have no such guard; most of those only start manually. Four are disabled in this repository's Actions settings because GitHub blocks `pull_request_target` on public repositories by default: `pr-check-after-approve.yml`, `pr-check-on-head-branch.yml`, `weighted-approval.yml`, and `weighted-approval-machine.yml`. Do not add an Actions policy that allows the event: it can run with secrets and write access on pull requests from strangers. After an upstream sync, check new workflows for the guard and this trigger.
  - **Calls to another repository:** the guard does not help when a job calls a reusable workflow that this fork cannot read. GitHub loads the called file before it evaluates `if`, rejects the whole workflow, and the run fails. `build-preview-cloudflare.yml` and `api-map-master.yml` call `deepseek-harness/dsh-api-map-pages` and are disabled in the Actions settings for this reason. Do not edit or delete them instead: the sync script restores upstream's version when the file conflicts. `scripts/sync-deepseek-release.ts` prints a warning for each such call; disable any new workflow it names and list it here.
- **Upstream sync (`.github/workflows/upstream-sync.yml`):** runs on schedule (`17 */6 * * *`), `workflow_dispatch`, and `push` to `master` (for `sync-privacy`):
  - `sync-evinelias`: merges new `evinelias/dsh-bun` `master` commits into PR branch `sync/evinelias-master` → `master` (or opens `[Upstream Sync Conflict] evinelias/dsh-bun`).
  - `watch-bun-releases`: checks `oven-sh/bun` latest release (forward-only), bumps `package.json` (`engines.bun`, `@types/bun`), the `bun-version:` pins in a fixed list of workflows (add a workflow to that list when you pin Bun in it), and `README.md`, runs the full Ubuntu verification suite, and opens PR `sync/bun-latest` → `master` only when green (otherwise opens `[Bun Upgrade Failed] Bun v<ver>`).
  - `watch-deepseek-releases`: checks `deepseek-ai/deepseek-harness` latest release (including prereleases), runs `bun scripts/sync-deepseek-release.ts --tag <tag>` and the full Ubuntu verification suite on `sync/deepseek-release`, and opens PR → `master` when clean and green (otherwise opens `[Upstream Release] deepseek-ai/deepseek-harness <tag>`).
  - `sync-privacy`: merges `master` into PR branch `sync/privacy-from-master` → `privacy`, and sets the packages that only `privacy` has to the merged version (or opens `[Privacy Sync Conflict] master -> privacy`).
  - Optional repo secret `UPSTREAM_SYNC_TOKEN` (PAT with `contents: write`, `pull_requests: write`, `issues: write`) enables bot-created PRs to auto-trigger `pull_request` CI; without it, workflows fall back to `GITHUB_TOKEN`, and the PR's runs stay `action_required` until someone approves them on GitHub.

### Tagging & Release Pipeline
- **Auto-release (`.github/workflows/auto-release.yml`):** triggers via `workflow_run` after `CI` succeeds on `master` or `privacy` (and manually via `workflow_dispatch` with `branch` and optional `force: true`).
- **Tag format:** `v<dsh-version>-bun<bun-version>` on `master` and `v<dsh-version>-bun<bun-version>-privacy` on `privacy`, derived from `package.json` `version` and `engines.bun`.
- **Version gate:** compares `(version, engines.bun)` against the latest reachable tag on that branch track (`v*` excluding `*-privacy` on `master`; `v*-privacy` on `privacy`) and skips non-version commits unless `force: true`. An existing tag is always skipped, so `force` cannot release the same versions again.
- **Releasing the same versions again:** push an annotated tag with the next revision, `v<dsh-version>-bun<bun-version>-r<N>` on `master` or the same with `-privacy` appended on `privacy`. The pushed tag starts `release.yml` directly.
- **Single-trigger dispatch:** creates and pushes the annotated tag with default `GITHUB_TOKEN` (avoiding duplicate `on: push: tags` triggers) and invokes `.github/workflows/release.yml` via `workflow_call`.
- **Release build (`.github/workflows/release.yml`):** also accepts direct `v*` tag pushes and `workflow_dispatch`; uses per-tag concurrency (`release-<tag>`), sets `DSH_TELEMETRY_DISABLED: '1'`, builds 4 targets (`windows-latest` x64, `macos-latest` ARM64 + Intel x64, `ubuntu-22.04` x64) via `bun run build:sidecar` + `tauri-apps/tauri-action@v1`, uploads standalone CLI + `rg` via `gh release upload --clobber`, and sets `make_latest=false` on `-privacy` releases so `master` keeps the repository Latest badge.
- **Docker images (`.github/workflows/docker.yml`, `docker/`):** the `linux-runtime` job in `release.yml` uploads `dsh-runtime-<triple>.tar.gz`, and `docker.yml` tests and publishes `slim` and `browser` images from it to `followthewhit3rabbit/dsh-bun` on Docker Hub, tagged `latest` on `master` and `privacy` on `privacy`. Pull requests that change `docker/` build the bundle from source and publish nothing. Publishing needs the secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`; without them the images are only tested.
- **The CLI executable is not complete by itself:** it loads `node-pty`, `sharp`, the LibreOffice engine, the Landlock launcher and the macOS Computer Use helper from `node_modules` beside it (`scripts/package-native-system.ts`). Without them, terminals fail on Windows, Office previews fail, Computer Use fails on macOS, and Linux hosts without `bwrap` refuse every shell command. Elsewhere terminals fall back to `Bun.Terminal`, which cannot pause a fast producer, and images fall back to `Bun.Image`; keep shipping both packages. `@xterm/*` is embedded through literal `require()` calls. `scripts/package-runtime.ts` packs all of it, except the LibreOffice engine, into `dsh-runtime-<triple>.tar.gz` for each release target, and `scripts/verify-runtime-archive.ts` opens a terminal in one.
- **macOS Computer Use helper:** `scripts/macos-cua-helper.ts` installs the application DeepSeek signed and published to npm for the version in `packages/computer-use/cua-macos/package.json`, so a build fails when that version is not on npm. Changes to its Swift source do not ship. Never sign it again: macOS ties the permissions users granted to its signature.
- **Files inside the executable:** `import.meta.url` and `createRequire()` do not reach package files there. Locate a package file or Worker entry with [`embeddedFile()`](packages/util/lazy-require/README.md#use-this-package) and list it in `scripts/compile-binary.ts`. Source tests pass without this, so also add it to step 7 of `scripts/verify-clean-binary.ts`.
- **Embedded `koffi` on Windows:** the sandbox loads it through `requireKoffi()` (`packages/subprocess/win32-process/src/koffi.ts`). Keep the literal `require('koffi')` there: Bun embeds a native addon only when the bundler can see the `require`, and `createLazyRequire()` hides it. Bun writes the addon to the temporary directory before loading it, so embed one only where sandboxed commands cannot write there. The Windows sandbox gives them a private directory, but Seatbelt and Landlock allow the shared one. When `koffi` does not load, refuse the command; never run it without the sandbox.
- **Desktop version constraint:** `apps/desktop/src-tauri/tauri.conf.json` `"version"` must remain strictly numeric `MAJOR.MINOR.PATCH` (e.g. `"0.3.0"`) for Windows WiX MSI compatibility; prerelease, Bun, and `-privacy` suffixes live only in Git tags and GitHub Release names. Do not modify `Cargo.toml`/`Cargo.lock` for routine release bumps.
- **macOS files from a local Mac:** when hosted macOS runners stay unavailable, `bun run release:macos <tag>` builds and checks the Apple silicon files from a clean checkout of the tag, and `--intel` builds the Intel files instead (this needs Rosetta and `rustup target add x86_64-apple-darwin`); `--publish` uploads them to that tag's release. It needs Rust and the Tauri CLI (`cargo install tauri-cli --locked`). Do not register a personal machine as a self-hosted runner while the repository is public: pull requests could run code on it.
- **Reproducible executables:** the same commit, Bun version and build command give a byte-identical `dsh-bun` in any checkout directory. Keep absolute paths out of build output: bundlers write virtual module ids into chunks, so make those ids relative, and pass `projectRoot` to `lightningcss`, which hashes the stylesheet path into class names. To check a change, run `build:sidecar` in two checkouts whose paths differ in length and compare `dist/dsh-bun`. `build:binary` gives another checksum because the output file name differs. Checked only on Apple silicon. `release:macos` rejects a `dsh-bun` or `rg` that contains the build directory; `dsh-desktop` records it on purpose. Files from `release:macos` also carry Tauri's signature, so their size and checksum differ from the compiler output.
- **Transient macOS runner capacity:** if a macOS job has no log and says `The job was not acquired by Runner`, no code ran. Retry only failed jobs with `gh run rerun <run-id> --failed`. A failed CI run blocks auto-release. Once a release starts, Linux bundles and Docker images run independently of macOS.

### Fork Gotchas
- **Bun changes:** record every new Bun API, compile flag, workaround and measurement in [BUN.md](BUN.md), including options that were tried and rejected.
- **CI runs no unit tests.** The Vitest suite has hundreds of failures on `master`, so run the affected specs on both the branch and its base, and compare failures by test name. Check the test count too: a base run in a worktree with a symlinked `node_modules` ran no tests and looked like a clean pass. `scripts/release/pack.spec.ts` fails intermittently under load. Unset `NODE_USE_SYSTEM_CA` first: with it, importing `node:tls` in Node 22 on a Mac takes about 2 seconds, so specs that start child processes, such as `host-process`, `macos-package-preset` and `retain-desktop-ci`, time out.
- **Official build:** `bun run build` must finish without errors or warnings, and the built-output tests (`test:web:built`, `built-bin.e2e.ts`) need it. CI does not run it. A step that passes prints nothing, so run its command alone to see its warnings. Its steps start Bun, never pnpm: see [BUN.md](BUN.md#build-and-checks).
- **Native addon:** run `bun run build:native-system` before the suite; without the addon, about 1,500 more tests fail, mostly with `Cannot find module`.
- **Two type checkers:** `bun lint` can call a type assertion redundant that the TypeRT analyzer's TypeScript compiler needs (TS2321 in `defineTool`). After removing assertions, run `bunx vitest run packages/typert/generator`.
- **`node:inspector` on Bun** has no `Runtime` domain, so a `Session` evaluates nothing. The NodeJS inspector connects to the endpoint `inspector.open()` creates instead, in `packages/experimental/inspector/src/worker/realms/host/bun-session.ts`, which also refuses `throwOnSideEffect`: Bun ignores that flag and would run a console expression while it is being typed.
- **Bun as package manager** ignores unknown flags without an error: pass `--registry`, not pnpm's `--config.registry`. Mocked tests cannot catch this; check against real Bun and a local registry server.
- **Servers that need no API key** (`privacy` only): set `keyless: true` on the `llm-pi-ai` profile. Never store a placeholder key: it goes out as `Bearer <placeholder>`, and a server that checks keys answers 401. Omitting `apiKeyEnv` is not the same, because pi-ai then looks for a key in the environment. A new protocol needs an entry in `KEY_HEADERS` (`packages/llm/llm-pi-ai/src/provider.ts`) before it can be keyless; first check on the wire that its client omits the header.
- **Plugin reload on Bun:** `require.cache` also holds ES modules, and deleting an entry reloads the file ([bun-modules.ts](packages/boot/hmr/src/bun-modules.ts)). Vitest runs on Node and does not cover this; `bun run test:external-plugins` does, and its last step needs `build:binary`.
- **`bun test` paths:** start paths in dot directories with `./`, or Bun finds no tests. Files that use `node:test` need `bun test`, not `bun <file>`.
- **Updating `privacy`:** merge `master` with a merge commit. A squash repeats the same conflicts at the next sync, and a rebase rewrites the published branch.
- **Every update to `privacy` needs a callout and telemetry check:** this covers upstream syncs, Bun or dependency upgrades, and merges from `master`. Before pushing, run `bun run test:enabled-plugins` on `privacy` and check what each new entry contacts, then run `bun run test:no-callouts` (needs `build:binary`). Both can miss code that they do not run, so also read the incoming diff for new hosts, telemetry events, and identifying headers. Disable what you find in a `cordis.privacy.patch.yml` before release.
- **Linux sandbox checks need the real architecture:** emulated amd64 on Apple silicon has no Landlock, so `docker/test/smoke.sh` fails there at the sandbox check. Use the `docker.yml` run of a pull request.
- **Docs gates:** `test:docs` already fails on `master`, and its `doc-standard.spec.ts` step can hang. Run the relevant `verify-*` scripts and check that no finding names your files.

## Upstream Repository Layout & Architecture

DeepSeek Harness is an all-plugin Cordis agent harness. Read [docs/architecture.md](docs/architecture.md) before changing `packages/`; follow [docs/AGENTS.md](docs/AGENTS.md) for documentation.

```
vendor/      Vendored Cordis (vendor/README.md)
packages/    @deepseek-ai/dsh-<pkg> workspaces at packages/<group>/<pkg>/
  core/                 agent/session API
  api/                  remote BFF
  typert/               type graphs
  llm/                  model providers
  shell/                command execution
  subprocess/           child-process management
  ssh/                  SSH execution providers
  terminal/             persistent terminals
  ptc-runtime/          PTC execution
  sandbox/              process confinement
  deliverables/         turn deliverables
  fs/                   filesystem access
  lsp/                  language servers
  skill/                skill loading
  web/                  search/fetch tools
  computer-use/         computer interaction
  browser-use/          browser interaction
  compaction/           context compaction
  context/              request context
  subagent/             delegated agents
  team/                 shared task coordination
  jobs/                 background jobs
  bundle/               profile bundles
  workflow/             workflow execution
  todo/                 todo_write tool
  plan/                 logged planning
  goal/                 session goals
  schedule/             scheduled follow-ups
  preset/               agent composition
  guard/                loop/tool guards
  extensions/           runtime self-modification
  session/              durable sessions
  session-query/        browsing/search/export
  attachment/           binary attachments
  spill/                output spill
  storage/              non-session storage
  workspace/            workspace entities
  feedback/             human feedback
  identity/             anonymous identity
  settings/             user settings
  credentials/          credentials/authorization
  account/              DeepSeek
  acp/                  automation-only ACP
  interaction/          human interaction
  boot/                 application boot
  sdk/                  JSON-RPC SDK
  host/                 GUI host
  client/               GUI client
  mcp/                  external tools
  experimental/         evaluated capabilities without a product-support commitment
  test-support/         test infrastructure
  util/                 zero-dependency utilities
python/      Python SDK/runtime (python/README.md)
native/      @deepseek-ai/node-addon-system source (native/README.md)
benchmarks/  performance gates
.agents/     Agent workflows/notes
docs/        Documentation (docs/AGENTS.md)
scripts/     gates and generators
website/     VitePress documentation projection
```

Package groups: [packages/README.md](packages/README.md). [Experimental status](packages/experimental/README.md#status) is independent of optional delivery; nonexperimental packages need product use or an explicit [classification](scripts/product-package-policy.ts).

## Commands

```sh
pnpm install            # node ^24.22.3 || >=26.13.1
pnpm run clean           # remove build outputs and safe residue from deleted packages
pnpm run test           # unit tests
pnpm run test:coverage  # CI coverage gate: per-file 100% on packages/*/*/src
pnpm run test:e2e       # real-API tests; self-skip without DEEPSEEK_API_KEY
pnpm run test:expected  # owner-local process expectations
pnpm run test:snapshot  # keyless recorded-session replay through shipped profiles; filter: -t <name>
pnpm run test:snapshot:record  # re-record expected outputs (needs key)
pnpm run typecheck
pnpm run lint
pnpm run duplication    # cross-file TypeScript clone detection
pnpm run build          # build:artifacts + build:check, concurrently
pnpm run build:artifacts # artifacts: tsc emits lib/types, tsdown bundles runtime, Web
pnpm run build:check    # typecheck aggregate tests/scripts against current build:artifacts output
pnpm run hygiene        # publint + workspace/package/dependency checks + NodeNext consumer check
pnpm run check:windows-wine  # ONLY when diagnosing a known Windows failure (needs wine); CI owns this signal
pnpm run doc-sync       # documentation gates (scripts/run-gates.ts)
pnpm run test:docs      # quick documentation checks (no build; doc-quick aggregate)
pnpm run website:build  # VitePress build (doubles as dead-link check)
pnpm dsh --profile headless "task"  # run one task from source (needs DEEPSEEK_API_KEY)
pnpm run demo:ptc -- "task"  # headless PTC mode run (needs key)
pnpm run dev:web | dev:desktop  # build:artifacts, then launch; Web also rebuilds client bundles on edits. start:web | start:desktop skip the build
make web|dev-web|desktop|dev-desktop|build  # the same commands; ARGS='--no-open' forwards options
```

### Host sandbox failures

If a required `gh`, `pnpm`, build, test, or generator command fails because the sandbox blocks credentials, network, IPC, watching, or nested `sandbox-exec`, retry unchanged with the narrowest host escalation. Require sandbox evidence; never bypass test failures or the product sandbox.

### Run relevant checks locally

Before pushing, follow [dsh-pre-push-checks](.agents/skills/dsh-pre-push-checks/SKILL.md); report only commands run. After `gh stack sync`, validate immediately; do not merge before checks pass.

- Match evidence to the surface: focused behavior tests, model/user-output snapshots, `doc-sync` for docs, built smokes for published paths, and real-API e2e for providers.
- Never default to the full suite or repeat a passing check for commit or push. CI owns exhaustive coverage and the platform matrix; rehearse all locally only by explicit request, for CI diagnosis, or for an irreducibly repository-wide change.
- `test:coverage`, not `test`, is the CI coverage gate ([why](docs/testing.md)).
- Develop with `build:artifacts`; before claiming completion, run `build:check` after the latest `build:artifacts`, or `build` ([layout](docs/development.md#typescript-project-layout)).
- **Web browser automation and GIF recording:** launch with `pnpm dsh web --patch apps/web/tests/pin-browse-picker.overlay.yml` to use the [in-page directory picker](apps/web/tests/pin-browse-picker.overlay.yml); omit this override only when testing native picker behavior explicitly.

## Secrets / .env

Windows packaging/signing: [required reading](apps/desktop/windows-signing/README.md).

Real-API tests/demos read `DEEPSEEK_API_KEY`, optional `DEEPSEEK_BASE_URL`, and root `.env`. cordis.yml allows `!!js` (never `!js`) under plugin `config` and entry `disabled`; other metadata stays literal, so conditional composition also uses overlays ([primer](docs/cordis-primer.md#loader-configuration)). Never commit credentials. CI e2e skips without a key; [testing.md](docs/testing.md) owns key policy.

## Conventions

- Packages use `@deepseek-ai/dsh-<name>`; vendor is [rescoped](docs/rescope.md) and `private: true`. Harness packages declare `@deepseek-ai/cordis` in `peerDependencies`/`devDependencies`. Workspace dependency sections use DSH `workspace:*`, vendor/native `workspace:~` ([rules](.agents/notes/implemented/process/2026-08-10-npm-release-sequences.md)).
- ESM everywhere (`"type": "module"`). Use package names across packages and `.ts` in local relative imports. Config subprocesses run built `lib/` under plain Node; source regressions use their declared launcher ([testing policy](docs/testing.md#test-subprocess-launch-modes)). The `dsh` CLI source launch runs through tsx's ESM-only hook (`node --import tsx/esm`); modules it reaches must stay ESM (no CJS-only exports). Raw/Web `cordis.yml` bare plugins must appear in their resolver manifest's `dependencies`; `verify-cordis-config` enforces it.
- **Registrations are effects**: every contribution goes through `ctx.effect()` / `ctx.on()`; a registry's `register()` returns the disposer, directly or through its documented registration handle.
- **Typed events use declaration merging** and merge-extensible maps. Event JSDoc needs `@mode` and payload `@param`. Public service methods document parameters and non-void returns. `SessionEventMap` members are required-on-read unless the envelope carries `ignorable: true`. Bump `SESSION_FORMAT_VERSION` only when existing discriminators cannot prevent unsafe interpretation; same-version changes require safe reader behavior ([review](.agents/notes/implemented/process/2026-10-08-session-reader-compatibility-review.md)).
- **Switch on discriminant tags.** Closed unions end in `assertNever`; merge-extensible unions fall through a documented default.
- **Waterfall listeners MUST call `next()`** to delegate; returning without it short-circuits the chain ([semantics](docs/cordis-primer.md#cordis-waterfall-semantics)).
- **Model-visible ⟺ logged**: anything that reaches a model request must be reconstructable from the session log; a new model-visible input requires a session event.
- **Session projections:** follow [dsh-session-projection](.agents/skills/dsh-session-projection/SKILL.md) when creating, extending, or reviewing one, or migrating a fold helper to one.
- **Plugins, not loop changes**: new behavior goes on documented extension points; changing `agent-loop` requires updating docs/architecture.md.
- **A capability seam comprises Service Definition / Service Provider / Consumer roles.** It is complete, never one role; split only when roles evolve independently ([glossary](docs/glossary.md#capability-seam)).
- **Prefer maintained dependencies over hand-rolling** when they genuinely delete owned code and tests ([policy](.agents/notes/implemented/process/2026-07-26-dependencies-over-hand-rolling.md)).
- **Explicit > implicit at package boundaries**: defaulting is an explicit `resolve(request): Spec` step in the owning implementation, never a hidden `?? default` inside `run()` (the `dsh-shell` request/spec split is the template).
- **No hardcoded tunables in plugins**: deployment-varying choices are validated `Config` fields changeable from cordis.yml; a `DEFAULT_*` constant or test hook is not configurability. Protocol constants, external specs, and security invariants stay fixed.
- **Misconfiguration fails loud** at load when self-contained, otherwise at the earliest resolvable point; never silently skip a missing referent. A value that a released version accepted is classified by its effect first ([G.9](docs/core-guidelines/general.md#g9)).
- **Opaque cross-boundary ids are branded** (`Branded<B>` from `dsh-brand`), never bare `string`.
- **Trust TypeScript at typed same-process boundaries.** Do not add runtime validation, fallback behavior, or hostile-input tests solely for values the static interface requires; validate at parser/config, queued, model/tool JSON, durable/file, worker, process, and wire boundaries.
- **No new assertions to `unknown`** (`as unknown` or `<unknown>`). Preserve or reduce the exact legacy baseline; use typed values or validation for replacements ([checker](scripts/verify-no-unknown-casts.ts)).
- **Source plane vs artifact plane, never mixed.** Static gates and tests resolve workspace imports through tsconfig `paths` to `src` and pass on a clean tree; gates consuming built `lib/` declare that dependency ([layout](docs/development.md#typescript-project-layout)).
- **Keep compiler faces explicit.** A package with both Host and Client programs exposes face-specific leaf configs and a solution-only root; repo-wide programs seed a face config, never the root solution ([layout](docs/development.md#typescript-project-layout)).
- **Error handling:** use typed, structured failures and localized, actionable reports. Coded errors and expected tool failures use `HarnessError`. Define handling ownership, containment, and failure guarantees; stop dependent work and visibly report untrusted state or unknown outcomes. Follow [dsh-error-handling](.agents/skills/dsh-error-handling/SKILL.md).
- **An empty `catch` names the error** and why; keep its `try` to one statement ([checker](scripts/verify-empty-catch.ts)).
- **Keep comments local.** Do not restate code, expand unrelated comments, or explain distant behavior without local need ([rationale](.agents/skills/dsh-prose-standard/SKILL.md)).
- **Ban `prove` + `nance`** ([checker](scripts/verify-concrete-terms.ts)).
- **Prefer symmetry for parallel values**; unexplained asymmetry usually signals a missed extraction.
- **Tests describe behavior, not correctness.** Change obsolete behavior with its tests; explain why in the PR.
- **Create Agent Notes only for durable decision rationale;** mechanical/local edits are exempt, including local UI changes ([scope](.agents/notes/README.md#when-to-write-one)). Archived notes are frozen: never edit or treat them as current authority ([archive policy](.agents/notes/README.md#archiving-and-deletion)).
- **Official plugin artwork:** use [dsh-official-plugin-artwork](.agents/skills/dsh-official-plugin-artwork/SKILL.md) for official and official experimental plugin icons; obtain designer approval before landing new glyphs.
- **Client UI copy is locale-owned.** Route product text through typed dictionaries and `t` or localized primitive props; `verify-client-ui-i18n` rejects hardcoded copy ([rules](packages/client/AGENTS.md#styling-and-localization)). English copy, including plugin titles, uses sentence case ([rule](.agents/skills/dsh-prose-standard/SKILL.md#required-coverage-by-prose-location)).
- **UI changes:** use [dsh-client-ui-ux](.agents/skills/dsh-client-ui-ux/SKILL.md) as the design and review entry point; load its references only as needed.
- **Testing policy** — [docs/testing.md](docs/testing.md). Every non-trivial model- or product-user-visible change updates a keyless recorded-session snapshot; [snapshot ownership](snapshots/AGENTS.md) reserves the top-level tree for session-driven cases and keeps other expected output owner-local. Fixtures replay on macOS/Linux; fix fixtures, not normalizers.
- **Design each tool's UI presentation up front.** Host presenters stay pure; Web cards derive from raw events and persisted result metadata ([cookbook](docs/cookbook/adding-a-tool.md)).
- **Plan unit, e2e, and snapshot coverage** for capability seams, lifecycle paths, and transcript output; include missing snapshot-harness support in the same change.
- **Both SDKs project the loop.** Agent-loop, session-lifecycle, and `SessionEventMap` changes update the TypeScript and Python SDK expected outputs in the same PR; `pnpm run test` covers neither ([surfaces](docs/testing.md#when-a-snapshot-test-is-required)).
- **Choose PR history deliberately.** Split independent changes and fix the introducing PR before propagation. Rebase branches with `rerere.enabled`; merge-forward only on the PR author's explicit request, keeping in-progress checkpoints. Rewrites use `--force-with-lease`, abort on remote movement, never raw `--force`.
- **Labels:** one PR `kind/*`, all material `area/*`, and native Issue Type ([taxonomy](.agents/notes/implemented/process/2026-08-08-unified-github-label-taxonomy.md)).
- **PR descriptions:** write and update every PR description with [dsh-pr-description](.agents/skills/dsh-pr-description/SKILL.md).
- TODO markers: `FIXME`/`TODO`/`XXX` by urgency ([semantics](docs/development.md)).
- Files end with exactly one trailing newline; `git diff --cached --check` (pre-commit) gates it.

## Review rules

Before finishing, self-review against [DSH Core Guidelines](docs/core-guidelines/README.md).

Read [docs/defensive-patterns/README.md](docs/defensive-patterns/README.md) before changing a package surface, remote service, client component or state, conversation or Session behavior, or lifecycle, concurrency, subprocess, and teardown code.

## Type safety and documentation

Everything compiles under `strict: true` with `noImplicitAny`; every remaining `any` explains why narrowing is infeasible. Every module and export has concise JSDoc for its non-obvious contract; function-like exports include `@param`/`@returns`, as enforced by `verify-export-jsdoc`. Heritage-declared members, plugin-protocol slots, and constructors keep their docs at the declaring Service Definition, protocol, or class.

Comments and docs state complete contracts and context, not reasoning transcripts. Use direct, concrete terms. Do not use metaphors. Before writing `contract`, `boundary`, or `shape`, ask whether a more exact term names the subject: write `response fields`, `JSON validation`, or `ESM exports` instead of `response shape`, `validation boundary`, or `module shape`. Keep `contract` for preconditions, postconditions, invariants, compatibility promises, and other obligations that callers, callees, implementers, providers, producers, or consumers rely on. Keep a literal process, wire, security, transaction, or lifecycle boundary. Do not narrate control flow or tests, preserve review history, or restate code. Keep behavior, failure, timing, ownership, and safe-use facts; link the rationale. Use [dsh-prose-standard](.agents/skills/dsh-prose-standard/SKILL.md) for decisions. Wire mechanically checkable invariants into an executed top-level gate and prove each changed acceptance path rejects an invalid case. Use narrow, justified exceptions instead of disabling a rule globally.

Docs accompany every code change: update affected README and JSDoc contracts together. Routine bilingual work follows [docs/AGENTS.md](docs/AGENTS.md); only explicit user invocation may run `dsh-translate-docs`. Current-state prose, one physical line per paragraph, one home per fact, and word budgets live there.

## Editing these instructions

`CLAUDE.md` symlinks `AGENTS.md` at root and `packages/`; edit the real file. Keep each rule self-contained while linking high-level docs. Condense when clarity survives; raise a `verify-doc-budgets` ceiling when the required content needs more space.

## Vendoring policy

`vendor/` packages are pinned source copies (manifest with upstream SHAs in [vendor/README.md](vendor/README.md)). Update via the sync procedure there; re-apply or retire the logged local modifications; rerun `pnpm run test && pnpm run build`.
