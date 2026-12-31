<div align="center">

# <img src="whale-bun.svg" width="190" alt="dsh-bun"><br>DeepSeek Harness for Bun · Privacy

*Unofficial Community Port*

**[Download privacy builds](https://github.com/whit3rabbit/dsh-bun/releases?q=privacy)** · [Privacy changes](#privacy-branch) · [Quickstart](#run) · [Benchmarks](#benchmarks) · [Docker](#docker) · [Desktop](#desktop) · [Developer notes](#run-from-source) · [License](#license)

Use [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) to write code, run commands and review changes in your workspace.<br>Choose the CLI, Web UI or Tauri desktop app. Each includes the Bun runtime.

English | [中文](README.zh.md)

</div>

> **Want DeepSeek sign-in, models and search?** Use [master](https://github.com/whit3rabbit/dsh-bun/tree/master) and the [standard releases](https://github.com/whit3rabbit/dsh-bun/releases/latest). For privacy defaults, always choose a tag ending in `-privacy`. The Latest badge points to master.

<a id="privacy-branch"></a>

## Privacy changes

This branch follows `master` and strips default outbound callouts through additive `cordis.privacy.patch.yml` overlays embedded in the binary. Everything below is disabled, removed, or changed by default, and verified in CI by `bun run test:no-callouts` across six profiles (`web`, `desktop`, `acp`, `sdk`, `sdk-preset`, `sdk-minimal`):

| Area | Disabled, removed, or changed |
| --- | --- |
| Telemetry & uploads | Disables `otel`, `session-telemetry-otel`, `desktop-product-telemetry`, `product-analytics`, `session-log-deepseek`, `plugin-package-inventory-deepseek`, `deepseek-llm-api-extensions`, and `remote-config`. Message feedback stays on your device. |
| DeepSeek account & default model | Disables `deepseek-account`, `deepseek-auth`, `llm-deepseek`, `llm-deepseek-account`, `ui-settings-account`, `ui-account-notifications`, `deepseek-account-notifications`, `deepseek-chat-import`, `web-search-deepseek`, and `web-deepseek-api`. Clears `agent-default-model` and replaces the official Models page with a vendor-neutral **Settings > Models** page. |
| Registries, mirrors & catalogs | Disables `plugin-recommendations`, `upstream-skills`, `ui-plugin-manager` registry probing, npm fallback mirrors (`registry.npmmirror.com`), and npm file CDNs (`jsdelivr`, `unpkg`, `npmmirror`). Hides 17 DeepSeek and China-hosted providers from the default catalog unless you configure them. |
| Optional bundles | Moves optional connectors, IM integrations, the sidebar browser, and external-calling experimental bundles to on-demand and excludes them from packaged assets (you can still install or re-enable them with a later patch layer). |
| Desktop page policy (CSP) | In the Tauri desktop app, the page loads scripts, styles, images, fonts, frames, and data only from itself and loopback addresses, stopping remote images in model replies from leaking your IP or prompt-injected URLs. See [Desktop app](PRIVACY.md#desktop-app). |
| Headers & identity | Strips `x-deepseek-harness-user-id`, `-session-id`, `-compact`, and OpenRouter attribution headers; sets `User-Agent` to `agent-client/1.0`, registers MCP OAuth as `Agent Client`, and uses a neutral default system prompt. |
| Web search | Replaces DeepSeek search with keyless DuckDuckGo and five rotating fallbacks (Parallel, Exa, Firecrawl, Keenable, Tavily). Set `fallbacks: []` on `web-search-keyless` to use DuckDuckGo only, or `searxngBaseURL` to use your own SearXNG server. |

**What still uses the network when you invoke a feature:** prompts go to the model provider you configure, web search sends queries to DuckDuckGo or its [fallbacks](PRIVACY.md#web-search), and web fetch contacts the requested URLs (in a regular browser via `dsh web`, remote images in replies still load). See [PRIVACY.md](PRIVACY.md) for the complete plugin-by-plugin and file-by-file record.

<a id="run"></a>

## Quickstart

Choose your system under **Assets**. Rename the file to `dsh-bun` (`dsh-bun.exe` on Windows). Run it from the download directory. If a build is missing, check an earlier release of the same edition.

| System | Download | Start the Web UI |
| --- | --- | --- |
| Windows x64 | `dsh-bun-x86_64-pc-windows-msvc.exe` | `.\dsh-bun.exe web` |
| macOS, Apple silicon | `dsh-bun-aarch64-apple-darwin` | `chmod +x dsh-bun && ./dsh-bun web` |
| macOS, Intel | `dsh-bun-x86_64-apple-darwin` | `chmod +x dsh-bun && ./dsh-bun web` |
| Linux x64 | `dsh-bun-x86_64-unknown-linux-gnu` | `chmod +x dsh-bun && ./dsh-bun web` |

**Choose by the features you need.** The single executable above is the quickest start, but it lacks some native modules:

| Feature | Single executable | [Desktop app](#desktop) | [Docker](#docker) or runtime archive |
| --- | --- | --- | --- |
| Terminals and image attachments | No | Yes | Yes |
| Word and PowerPoint previews | No | Yes | No |
| Sandboxed commands on Windows and macOS | Yes | Yes | Yes, with the archive |
| Sandboxed commands on Linux | Only with `bwrap` installed | With `bwrap` or Landlock | With Landlock; the archive can also use `bwrap` |

DSH refuses a command that it cannot sandbox. For the archive, extract `dsh-runtime-<target>.tar.gz` for your system, keep `dsh`, `rg` and `node_modules` together and run `./dsh web` (`.\dsh.exe web` on Windows).

> **Using an older Windows `.exe`? Update it.** Before `v0.3.0-rc.5-bun1.5.0-r2-privacy`, the single executable ran commands without a sandbox, even when one was selected.

The Windows `.exe` contains its sandbox library, `koffi`, and unpacks it into your temporary folder when it runs. If security software blocks that file, sandboxed commands are refused. Allow it, set `BUN_TMPDIR` to a permitted folder outside your workspace, or use the desktop app.

Open the URL printed in the terminal. In **Settings > Models**, add a provider and select a model, then [open a workspace](docs/user/guide/index.md).

Read [Safety](SAFETY.md) before running this preview. Commands and plugins can access your files and credentials. Protect the keys and sessions stored in `~/.dsh` (`%USERPROFILE%\.dsh` on Windows).

## Benchmarks

### macOS 27.2.1 · DSH 0.4.0-rc.1 · Bun 1.5.0

Measured on 2026-12-28 on an M4 Max with 36 GB of RAM. Both Bun executables were built locally from the tagged commits.

| Build | Version | Commit |
| --- | --- | --- |
| master | `v0.4.0-rc.1-bun1.5.0-r6` | [`2b7f45e67d`](https://github.com/whit3rabbit/dsh-bun/commit/2b7f45e67d) |
| privacy | `v0.4.0-rc.1-bun1.5.0-r6-privacy` | [`6d95136734`](https://github.com/whit3rabbit/dsh-bun/commit/6d95136734) |
| Upstream | `@deepseek-ai/dsh@0.4.0-rc.1` from npm | Not recorded |

| Metric | Upstream · Node.js 26.15.1 | master · Bun 1.5.0 | privacy · Bun 1.5.0 |
| --- | ---: | ---: | ---: |
| CLI `--help` | 73–82 ms | 26 ms | 27 ms |
| First HTTP 200 | 1,475 ms | 728 ms | 636 ms |
| Requests per second | 2,450 | 4,070 | 4,080 |
| Latency, p95 / p99 | 169 / 401 ms | 48 / 48 ms | 47 / 48 ms |
| Idle RSS after 5 s | 234 MiB | 309 MiB | 300 MiB |
| npm install or Bun executable | 632.18 MiB | 227.85 MiB | 242.67 MiB |

Both Bun builds started faster and served more requests, but used more memory than upstream. Values are medians of 10 server starts, each followed by 1,000 requests over 100 connections, with none dropped. An earlier Bun build (DSH 0.3.0-rc.4, before the Web UI was embedded) reached HTTP 200 in 340 ms on this Mac.

### Windows 11 · DSH 0.3.0-rc.5 · Bun 1.5.0

On a Core i9-14900F with 64 GB of RAM, the first authenticated response took **590 ms on master** and **545 ms on privacy**, down from **2,490 ms upstream**. These tests measure the local server and CLI. They exclude model inference.

![Windows results relative to upstream. CLI startup time fell 71% on master and 69% on privacy. Time to HTTP 200 fell 76% and 78%. Throughput rose 18% and 26%.](docs/assets/bun-windows.svg)

Across two passes, each build started the CLI 22 times and the server 10 times. Each server handled 1,000 requests over 100 connections. All three builds completed all 10,000 requests. Values are rounded.

| Metric | Upstream · Node.js 26.13.0 | master · Bun 1.5.0 | privacy · Bun 1.5.0 |
| --- | ---: | ---: | ---: |
| CLI `--help` | 120 ms | 35 ms | 37 ms |
| First HTTP 200 | 2,490 ms | 590 ms | 545 ms |
| Requests per second | 1,690 | 2,000 | 2,130 |
| Latency, p95 / p99 | 84 / 88 ms | 87 / 88 ms | 83 / 84 ms |
| Working set after 5 s | 259 MiB | 26 MiB | 25 MiB |
| npm install or Bun executable | 644.68 MiB | 246.47 MiB | 246.70 MiB |

**Startup improved most.** Tail latency barely changed. Windows trims the Bun working set after startup, so the smaller reading overstates memory savings. The size comparison counts upstream’s entire `node_modules` directory and only the Bun executable, excluding its native modules.

<details>
<summary>Test conditions, memory samples and earlier Windows results</summary>

The [Bun](scripts/benchmark.ts) and [upstream](scripts/benchmark-upstream.ts) scripts time a fresh process through token authentication and the first successful page load. The Windows comparison uses `@deepseek-ai/dsh@0.3.0-rc.5`. The privacy build also starts fewer services, so the differences reflect the whole distribution.

| Windows working set | 1 s | 2 s | 3 s | 4 s | 5 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| master (MiB) | 222.7 | 2.2 | 21.3 | 22.0 | 26.1 |
| privacy (MiB) | 211.4 | 1.9 | 20.0 | 20.7 | 25.3 |

After `Bun.gc(true)`, the Windows host calls `SetProcessWorkingSetSize` to evict resident pages. Those allocations can still be in use. Upstream skips this step.

On macOS, the 10 server starts ranged from 647 to 901 ms on master, 610 to 725 ms on privacy and 915 to 1,612 ms upstream. Each Bun start used an empty DSH home; upstream reused one home within each pass. Each Bun build ran `--help` 30 times. Upstream ran it 11 times in each of two passes, so the table gives both medians. In earlier tests, some bursts dropped connections at 256, with no drops observed at 160 or fewer.

The earlier Windows x64 results came from the DSH 0.2.1-alpha.4 checkout with Bun 1.3.5. The upstream version was not recorded. Hardware and load settings differed. Compare only within this table. The desktop sizes cover the shells alone.

| Earlier Windows test | Upstream | Bun 1.3.5 |
| --- | ---: | ---: |
| npm install or executable | 460.74 MB | 120.36 MB |
| Desktop shell | Electron ≥230 MB | Tauri 3.91 MB |
| CLI `--help` | 130–250 ms | 400 ms |
| HTTP 200 | 1,800–2,500 ms | 1,800–2,100 ms |
| Working set | 180–320 MB | 22–29 MB |
| Requests/s | 250–400 | 1,411–1,572 |
| p95 / p99 | 1,200–2,000 / ≥2,500 ms | 583 / 626 ms |

</details>

<a id="docker"></a>

## Docker

Check [Docker Hub](https://hub.docker.com/r/followthewhit3rabbit/dsh-bun/tags) for the `privacy` tag first. If it is missing, use the local build below. The `latest` image enables DeepSeek services. Run from the project directory you want the container to edit.

```sh
docker run -it --rm --name dsh-privacy -p 127.0.0.1:3080:3080 \
  -v dsh-privacy-home:/home/dsh -v "$PWD:/workspace" \
  followthewhit3rabbit/dsh-bun:privacy
```

Open the login URL that it prints and keep it private. It changes on restart. The named volume keeps your sessions, settings and credentials. Use a separate volume for each edition.

**On a Mac, Docker Desktop needs [two more options](docker/#on-a-mac)**, or the agent's shell commands cannot use your project.

| Edition | Web UI | With Chromium and Playwright |
| --- | --- | --- |
| Standard | `:latest` | `:latest-browser` |
| Privacy | `:privacy` | `:privacy-browser` |

<details>
<summary>Build the privacy image locally if the tag is unavailable</summary>

From a fresh `privacy` checkout with Bun installed, use `aarch64` for ARM64 or replace it with `x86_64` for x64.

```sh
bun install --frozen-lockfile
bun run build:linux-runtime
mkdir -p dist/privacy-bundle
tar -xzf dist/linux-runtime/dsh-runtime-aarch64-unknown-linux-gnu.tar.gz -C dist/privacy-bundle
docker build --build-context bundle=dist/privacy-bundle --target slim -t dsh-bun:privacy-local docker
```

Return to your project directory. In the run command above, replace `followthewhit3rabbit/dsh-bun:privacy` with `dsh-bun:privacy-local`.

</details>

Images support Linux x64 and ARM64. Shell commands require Landlock on the host. Chromium runs without its own sandbox. See the [Docker guide](docker/) for version pins, permissions and remote access.

<a id="desktop"></a>

## Desktop app

Tauri v2 opens the Web UI in a native window and manages the local Bun server. The installer includes the engine and native modules. External links open in your default browser.

| System | Installer in [Releases](https://github.com/whit3rabbit/dsh-bun/releases?q=privacy) |
| --- | --- |
| macOS | `_aarch64.dmg` (Apple silicon) or `_x64.dmg` (Intel) |
| Windows x64 | `_x64-setup.exe` or `.msi` |
| Linux x64 | `.AppImage`, `.deb` or `.rpm` |

macOS and Windows may warn about unsigned installers. Verify the release and edition before opening the file.

Another product can use the window with its own engine and settings. Each release has the window alone as `dsh-desktop-<target>`. Start it with `--launch <file> [arguments...]`, or put the file in a macOS app as `Contents/Resources/launch.json`:

```json
{ "command": ["/path/to/program", "argument"], "env": { "PATH": "/usr/bin:/bin" }, "title": "My product" }
```

The window adds the arguments, then `--no-open --port <number>`, runs the program in the current directory, and opens the address after `dsh web: ` in its output. The number depends on the title, so that the page keeps its stored data. It is 0 when that port is taken. Only `command` is required. The program must end when its standard input closes.

<a id="run-from-source"></a>

<details>
<summary><strong>Developer notes · Build from source, Bun changes and checks</strong></summary>

### Build from source

Install [Bun](https://bun.sh) (>= 1.5.0). The desktop build also needs [Rust](https://rustup.rs) and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
git clone --branch privacy https://github.com/whit3rabbit/dsh-bun.git
cd dsh-bun
bun install --frozen-lockfile
bun run build:binary
./dist/dsh-bun web
```

Keep the contents of `dist/` together. After the first build, `bun apps/cli/src/bin.ts web` runs the host from source. For desktop development, run `bun run build:sidecar`, then `cargo run` in `apps/desktop/src-tauri`.

### How the Bun port works

The port keeps the [Cordis kernel and plugin interfaces](docs/architecture.md). [BUN.md](BUN.md) lists the Bun features it uses, the options tried and their measurements.

| Area | Implementation |
| --- | --- |
| Workspaces | Bun workspaces and `bun.lock` replace pnpm for the fork build. Package exports point Bun to TypeScript sources. |
| Workers and loading | `Bun.Transpiler` handles TypeScript in the PTC runtime. Boot skips Node loader hooks on Bun’s virtual paths. Hot reload replaces plugins through `require.cache`, which on Bun also holds ES modules. |
| [Web server](packages/host/webserver/src/index.ts) | Bun runs the upstream server, which listens through `node:http`, so plugins, the RPC gateway, terminals and hot reload keep their interfaces. An Elysia instance is attached, but no package in this repository adds routes to it. |
| [Compiled CLI](scripts/compile-binary.ts) | The CLI and desktop sidecar use ESM bytecode. They embed the Web UI, built-in plugins and TypeRT manifests. Automatic loading of local `bunfig.toml` and `.env*` is off. |
| RPC | The gateway handles JavaScriptCore method signatures. Never add `--minify` to binary builds. RPC binding reads parameter names from function source. |
| [Plugin installs](packages/boot/plugin-manager) | `BUN_BE_BUN=1` runs Bun’s package manager from the executable. Both `--trim` and `--aot` remove that capability. Registry selection uses `--registry`. |
| [Native modules](scripts/package-native-system.ts) | Packaging stages terminal, image and file-locking dependencies beside the executable. Windows uses `bun:ffi` for system calls. Linux bundles the Landlock launcher. |
| [Desktop](scripts/build-sidecar.ts) | Tauri v2 replaces Electron. The build selects the sidecar and ripgrep for the target architecture. |
| [Privacy](PRIVACY.md) | Cordis overlays disable DeepSeek services. The compiled host embeds the base and Web overlays. Packaging excludes optional network integrations. |

### Checks and benchmarks

| Command | Scope |
| --- | --- |
| `bun run lint` | Generate TypeRT sources, then run `bun lint --no-script`. Use `bun run lint:fix` to apply fixes. |
| `bun run check:types` | Run `bun check` on host and client sources. New diagnostics above the per-file baseline fail the check. |
| `bun run test:boot` | Start Cordis and the web server, then test the login token and authenticated page. |
| `bun run test:plugins` | Refresh the [plugin compatibility report](https://github.com/whit3rabbit/dsh-bun/blob/privacy/docs/PLUGIN_COMPATIBILITY.md). |
| `bun run test:enabled-plugins` | Fail when a profile enables a plugin, or an enabled plugin names a DeepSeek or China-hosted service, that nobody has reviewed. Needs no build. |
| `bun run test:no-callouts` | After the binary build, observe six profiles (including desktop) for 12 seconds each and answer one message with a mock model. The check only sees requests that use the recording proxy and verifies the desktop page policy. |
| `bun run benchmark` | Measure the local build after `build:binary`. |

To reproduce the Windows comparison, use DSH 0.3.0-rc.5, Bun 1.5.0 and Node.js 26.13.0. Run these commands from the repository root. Run each benchmark twice and record both the DSH and runtime versions.

```sh
npm install --prefix ../upstream-dsh @deepseek-ai/dsh@0.3.0-rc.5
bun run benchmark:upstream
```

[CI](.github/workflows/ci.yml) builds the client and Web UI once, then reuses them with `build:binary:prebuilt`. The [sync workflow](.github/workflows/upstream-sync.yml) checks upstream releases and proposes merges from master into privacy.

The compiled executable runs PTC programs.

</details>

## Support for Oh My BunDSH

[Oh My BunDSH](https://github.com/whit3rabbit/oh-my-bundsh) is a separate project that runs the privacy edition of this port as its engine and adds its own launcher and plugins. Its code stays there. This repository has the general interfaces that it needs, and any other product or plugin can use them:

| Area | What was added | Oh My BunDSH uses it for |
| --- | --- | --- |
| [Desktop window](#desktop) | `--launch` starts another program in the window, and each release has the window alone ([#101](https://github.com/whit3rabbit/dsh-bun/pull/101)). Page dialogs, stored page data, hidden windows and dropped files work ([#104](https://github.com/whit3rabbit/dsh-bun/pull/104)). | `bundsh desktop` and the Mac app |
| [Context meter](packages/client/ui-conversation/README.md) | A plugin can replace the ring below the message box through the slot `conversation.composer.meter` ([#109](https://github.com/whit3rabbit/dsh-bun/pull/109)). | Its context gauge |
| [Terminal input](packages/api/terminal-controller/README.md) | `writeBinary()` sends raw bytes to local and SSH terminals, for mouse reports ([#133](https://github.com/whit3rabbit/dsh-bun/pull/133)). | Its Ghostty terminal, not in a release yet |
| [File contents of a turn](packages/deliverables/workspace-changes/README.md) | `ctx.workspaceChanges.contents()` returns a changed file exactly as it was before and after a turn ([#131](https://github.com/whit3rabbit/dsh-bun/pull/131)). | `/undo` and `/redo` |
| [GitHub and GitLab](docs/subsystems/forge.md) | Providers can open change requests and read why checks failed, and an application can bring its own settings page ([#137](https://github.com/whit3rabbit/dsh-bun/pull/137)). The privacy build contains these plugins, switched off ([#139](https://github.com/whit3rabbit/dsh-bun/pull/139)). | Its GitHub, GitLab and Gitea plugin |
| [Language servers](packages/lsp/lsp/README.md) | `ctx.lsp` reports diagnostics, proposes renames and accepts file changes ([#45](https://github.com/whit3rabbit/dsh-bun/pull/45)). | Its `lsp` plugin, which carries a copy of these packages |
| [Sandbox](packages/sandbox/sandbox/README.md) | A policy can block the network and the reading of named paths, on macOS and on Linux with `bwrap` ([#78](https://github.com/whit3rabbit/dsh-bun/pull/78)). | Confining language servers |
| [Tool schemas](packages/llm/llm-pi-ai/README.md#tool-parameters) | A plugin can adapt each tool's schema to the endpoint through `llm-pi-ai/tool-parameters` ([#52](https://github.com/whit3rabbit/dsh-bun/pull/52)). | Its `schema-compat` plugin |
| [Model providers](https://github.com/whit3rabbit/dsh-bun/blob/privacy/packages/llm/llm-pi-ai/README.md), privacy only | Plugins can list providers on the Models page with `ctx.piAiProviders.offer()` ([#42](https://github.com/whit3rabbit/dsh-bun/pull/42)), and `keyless` sends no key to a server that needs none ([#89](https://github.com/whit3rabbit/dsh-bun/pull/89)). | Its provider list and free models |

It also builds on parts that every user of this port gets: the [`dsh-runtime` archives](#run), the [Docker images](#docker), the [agent browser](packages/experimental/browser-cdp/README.md) and [Computer Use](packages/computer-use/cua/README.md) add-ons, and the rule that a project's `.env` file is ignored unless `DSH_PROJECT_ENV=1` is set ([#76](https://github.com/whit3rabbit/dsh-bun/pull/76)).

## License

[MIT](LICENSE). DeepSeek AI created DeepSeek Harness. [EVIN and contributors](https://github.com/evinelias/dsh-bun) developed the original Bun port.
