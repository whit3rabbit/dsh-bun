# Privacy Branch Changes (`privacy`)

This document records every change on the `privacy` branch relative to `master` in `dsh-bun`.

## Overview & Design Principles

The `privacy` branch ships a barebones, zero-callout distribution:

- **No default outbound callouts** to DeepSeek services, `.cn` domains, Chinese mirrors/CDNs, telemetry collectors, remote-config endpoints, or third-party recommendation/market endpoints.
- **No DeepSeek account or model required:** no profile asks for a DeepSeek sign-in or selects a DeepSeek model by default.
- **Requests only when you use a feature:** the model provider you configure receives your prompts, DuckDuckGo (or a [fallback](#web-search)) receives web search queries, and `web_fetch` contacts the pages it is asked to read.
- **Additive overlays only:** upstream `cordis.patch.yml` files remain untouched. Privacy overrides live in `cordis.privacy.patch.yml`, listed last in each bundle's `dsh.bundle.patch` array so user profile patches, home patches, and `--patch` overlays still take precedence.
- **Compiled binary parity:** `packages/boot/app-boot/src/builtin-bundles.ts` embeds the `base` and `web-app` privacy patch layers as text imports so the standalone `dsh-bun` executable applies identical defaults.
- **Opt-in, not deleted:** disabled core features can be re-enabled via a later patch layer, and removed external/China/DeepSeek optional bundles are moved to `ON_DEMAND_BUNDLES` / excluded from packaged assets so users can install them explicitly if desired.
- **Release tagging:** `privacy` releases use `v<dsh-version>-bun<bun-version>-privacy` with `make_latest=false` so `master` keeps the repository's Latest release badge.

---

## Disabled Plugins & Default Config Overrides (Additive Patch Overlays)

### `packages/bundle/base/cordis.privacy.patch.yml`

Disabled rows (12):

| Plugin ID | What disabling it stops |
| --- | --- |
| `deepseek-llm-api-extensions` | Registry through which plugins attach `dsh_*` request fields and attribution headers to DeepSeek LLM calls |
| `session-log-deepseek` | Sending `dsh_session_log` (full session log) and attribution headers to official DeepSeek requests |
| `plugin-package-inventory-deepseek` | Sending `dsh_plugin_packages` (installed plugin names and versions) to DeepSeek requests |
| `session-telemetry-otel` | Exporting session telemetry via OpenTelemetry |
| `otel` | OpenTelemetry exporter runtime |
| `deepseek-account` | DeepSeek account login/session backend (`platform.deepseek.com` / `harness.deepseek.com` / `device_id`) |
| `deepseek-auth` | DeepSeek account/API authentication provider |
| `llm-deepseek` | Built-in DeepSeek LLM route |
| `llm-deepseek-account` | DeepSeek account-backed LLM route |
| `web-search-deepseek` | DeepSeek-hosted web search tool |
| `web-deepseek-api` | DeepSeek web API transport |
| `upstream-skills` | Downloading upstream connector skills (e.g. from `codeload.github.com`) |

Config overrides:

- `plugin-manager`:
  - `fallbackRegistries: []` — removes fallback npm/mirror registries (such as `registry.npmmirror.com`).
  - `detailNpmFileSources: []` — disables external npm file CDN fetches (`jsdelivr`, `unpkg`, `npmmirror`).
- `llm-pi-ai`:
  - `excludedCatalogProviders` — hides 17 DeepSeek and China-hosted providers from the default model catalog directory (providers that the user configured or a plugin offers remain visible):
    - `deepseek`
    - `ant-ling`
    - `kimi-coding`
    - `minimax`
    - `minimax-cn`
    - `moonshotai`
    - `moonshotai-cn`
    - `qwen-token-plan`
    - `qwen-token-plan-cn`
    - `qwen-token-plan-individual`
    - `qwen-token-plan-individual-cn`
    - `xiaomi`
    - `xiaomi-token-plan-ams`
    - `xiaomi-token-plan-cn`
    - `xiaomi-token-plan-sgp`
    - `zai`
    - `zai-coding-cn`

- `agent-default-model`: empty `provider` and `model`, so no DeepSeek model is preselected.
- `auxiliary-model`: `candidates: []`, so session titles and other small tasks use the conversation's model. The default candidates are the two DeepSeek routes: with one of them enabled, titles of conversations on every other model would go to DeepSeek too.
- `web`: `searchProvider: duckduckgo`, with the base row's `fetchProvider: http` repeated because a patch replaces the whole config.

Added row:

- `web-search-keyless` (`@deepseek-ai/dsh-web-search-keyless`): see [Web search](#web-search).

### `packages/bundle/web-app/cordis.privacy.patch.yml`

Disabled rows (10):

| Plugin ID | What disabling it stops |
| --- | --- |
| `desktop-product-telemetry` | Desktop telemetry collection (`dsh-otel-collector.deepseeksvc.com`) |
| `product-analytics` | Product analytics event tracking |
| `ui-settings-account` | DeepSeek login/account UI and the `trtgsjkv6r.feishu.cn` contact link (launcher falls back to the plain Settings button) |
| `ui-account-notifications` | Account notification polling (`harness.deepseek.com`) |
| `deepseek-account-notifications` | The Host service behind that polling, which also reports clicks on notifications (new in 0.4.1-alpha.1) |
| `deepseek-chat-import` | DeepSeek chat import integration |
| `ui-settings-session-log` | Session-log upload settings UI |
| `plugin-recommendations` | Backend plugin recommendation fetching |
| `client-ui-plugin-recommendations` | Client plugin recommendations UI |
| `ui-settings-models` | The official Models page, its DeepSeek card and sign-in, and the first-run DeepSeek preview notice and onboarding dialogs |

Config overrides:

- `ui-plugin-manager`: `registryProbeEnabled: false` — disables automatic registry / `registry.npmmirror.com` probing.
- `web-runtime`: in the desktop app only, `contentSecurityPolicy` limits what the page may load. See [Desktop app](#desktop-app).

Added rows:

- `ui-settings-endpoints` ([`dsh-client-ui-settings-endpoints`](packages/client/ui-settings-endpoints/README.md)): the Models page of this branch. It connects local servers, gateways, and hosted providers and sets the default and auxiliary models. On first run, a prompt that names no other vendor leads to it. The page contacts a server only for **Fetch models**: the address in the form, or OpenRouter. A custom endpoint saved with an empty key is stored as `keyless`: it is sent no key, not even one from the environment. It names OpenAI and Anthropic; a plugin can list more services, including excluded ones, with `ctx.piAiProviders.offer()`, which contacts nothing.

The plugin registry page, `ui-settings-plugin-registry` ([`dsh-client-ui-settings-plugin-registry`](packages/client/ui-settings-plugin-registry/README.md)), comes from `cordis.bun.patch.yml`, which this branch shares with `master`. It sets the npm registry plugins are installed from. It contacts nothing itself. See [Use your own npm registry or plugin index](#own-registry).

The two Models pages share one place in Settings. To use the official page, enable `ui-settings-models` and disable `ui-settings-endpoints` in a later patch layer:

```yaml
- id: ui-settings-models
  disabled: false
  config:
    credentialOnboarding: false
- id: ui-settings-endpoints
  disabled: true
```

### `packages/bundle/sdk-minimal/cordis.privacy.patch.yml`

`sdk-minimal` does not layer over `dsh-base`, so it carries its own overrides:

- Disables the 3 telemetry/extension rows `deepseek-llm-api-extensions`, `session-log-deepseek`, and `plugin-package-inventory-deepseek`.
- Disables `deepseek-auth` and `llm-deepseek`, and adds `llm-pi-ai` in their place, with the same `excludedCatalogProviders` as the base layer.

It has no web tools, so no search provider applies.

### `packages/bundle/acp-app/cordis.privacy.patch.yml`

- `acp`: empty config, which removes the pinned DeepSeek route. ACP agents use the `agent-default-model` selection.

### `packages/bundle/sdk-app/cordis.privacy.patch.yml`

- `plugin-recommendations` (`disabled: true`): stops backend plugin recommendation fetching for the SDK.

### `apps/desktop-host/cordis.privacy.patch.yml`

- `remote-config` (`disabled: true`) — stops polling the vendor remote-config endpoint by default.
- Allowlisted in `scripts/check-workspace-constraints.ts` under `@deepseek-ai/dsh-desktop-host`.

---

## Stripped Headers, Identity & Safe Defaults

| File | Before | After |
| --- | --- | --- |
| `packages/llm/llm/src/attribution.ts` | `APP_IDENTITY = { product: 'deepseek-harness', version, url: 'https://github.com/deepseek-ai/deepseek-harness', ... }` (`User-Agent: deepseek-harness/<v> (+https://github.com/deepseek-ai/deepseek-harness)`) | `product: 'agent-client'`, `url: ''`; `userAgent()` omits ` (+url)` when `url === ''` |
| `apps/cli/src/profile-boot.ts` | Set `process.env.DSH_USER_AGENT_SUFFIX = 'dsh-profile/<profile>'` in `runProfile()` | Removed so profile names are no longer leaked in `User-Agent` |
| `packages/llm/llm-deepseek/src/adapter.ts` | Sent `x-deepseek-harness-user-id`, `x-deepseek-harness-session-id`, and `x-deepseek-harness-compact: '1'` | Removed all `x-deepseek-harness-*` identity and marker headers |
| `packages/llm/llm-deepseek/src/listing.ts` | Read `client_requirements[APP_IDENTITY.product]` and `client_metadata[APP_IDENTITY.product]` | Uses local `const CLIENT_LISTING_KEY = 'deepseek-harness'` so incoming `/models` JSON decoding stays decoupled from outbound `APP_IDENTITY.product` |
| `packages/llm/llm-pi-ai/src/discovery.ts` | Injected `http-referer: https://deepseek.com` and `x-title: DeepSeek Harness` for OpenRouter | Removed both headers |
| `packages/web/web-fetch-http/src/index.ts` | `DEFAULT_USER_AGENT = 'deepseek-harness/0.0.1 (+https://github.com/deepseek-ai)'` | `'agent-client/1.0'` |
| `packages/web/web-search-deepseek/src/provider.ts` | `USER_AGENT = 'deepseek-harness/0.0.1'` | `'agent-client/1.0'` |
| `packages/web/web-deepseek-api/src/transport.ts` | `USER_AGENT = 'deepseek-harness/0.0.1'` | `'agent-client/1.0'` |
| `packages/web/web-deepseek-api/src/index.ts` | `sendOriginalQuestion` defaulted to `true` (sends triggering user question as `ori_question`) | Defaults to `false` |

---

## Runtime Capabilities Added for Zero-Callout Operation

- **Empty CDN file source list (`plugin-manager`):**
  - `packages/boot/plugin-manager/src/index.ts`: removed `.min(1)` from `detailNpmFileSources` schema.
  - `packages/boot/plugin-manager/src/bundle-detail.ts`: returns `undefined` early in `filesOf()` when `options.npmFileSources.length === 0`.
- **Volatile catalog provider filtering (`llm-pi-ai`):**
  - `packages/llm/llm-pi-ai/src/config.ts`: added `excludedCatalogProviders: Volatile<string[]>` (default `[]`).
  - `packages/llm/llm-pi-ai/src/index.ts`: filters `catalogProviderIds()` in `directoryEntries()` while keeping explicitly configured `profiles` visible; re-evaluated on `loader/volatile-update`.
- **Bundle manifest & embedded binary wiring:**
    - Updated `files` and `dsh.bundle.patch` in `packages/bundle/base/package.json`, `packages/bundle/web-app/package.json`, `packages/bundle/sdk-minimal/package.json`, and `apps/desktop-host/package.json`.
  - Embedded `base/cordis.privacy.patch.yml` and `web-app/cordis.privacy.patch.yml` in `packages/boot/app-boot/src/builtin-bundles.ts`.

---

## Provider-Neutral Defaults

- **No default model.** The base privacy layer clears `agent-default-model`; choose a model in Settings > Models or set that row. The ACP profile, the SDK server, and both SDK clients use this selection when no route is given. `subagent-dsh-sdk` requires `provider` and `model`.
- **Explicit DeepSeek route.** The SDK server still mounts the DeepSeek adapter when a client passes `provider: 'deepseek-official'`. Nothing selects it by default.
- **`sdk-minimal`** disables `deepseek-auth` and `llm-deepseek`, and mounts `llm-pi-ai`.
- **System prompt.** `HARNESS_IDENTITY_TEXT` in `packages/core/system-prompt/src/index.ts` holds the opener and rules of the pi coding agent's default prompt. The `chat` and `cordis` presets are edited in place, because an overlay replaces a preset row's entire config.
- **Branding** is unchanged: the DeepSeek name and artwork stay. Account prompts, DeepSeek onboarding, the DeepSeek first-run notice, and outbound requests are removed.
- **MCP OAuth** registers as `Agent Client`.
- **Feedback** given on a message stays on the device, and the dialog says so.

## Web search

DuckDuckGo is the default search provider in the `web`, `headless`, `acp`, `sdk`, and `sdk-preset` profiles, with Parallel, Exa, Firecrawl, Keenable, and Tavily as fallbacks. [`dsh-web-search-keyless`](packages/web/web-search-keyless/README.md) needs no account or key. Both DeepSeek search providers are disabled.

- **Who receives a query:** `html.duckduckgo.com` first. When DuckDuckGo refuses, fails, or has a long queue, the query goes to one of `mcp.parallel.ai`, `mcp.exa.ai`, `api.firecrawl.dev`, `api.keenable.ai`, and `api.tavily.com`, in rotation, and to the next one if that fails too. Nothing is sent until a search runs.
- **What is sent:** the query, your IP address, and the `User-Agent` `agent-client/1.0`. No session, model, or user identifier is added. Each company's own policy decides how long it keeps queries; Keenable's documentation says it logs every keyless search.
- **DuckDuckGo only:** set `fallbacks: []` on the `web-search-keyless` row, or list only the services you accept. Searches then fail while DuckDuckGo refuses.
- **None of these companies:** set `searxngBaseURL` on the `web-search-keyless` row to your own SearXNG server and select `searxng`. Queries then go to that server only, which asks the search engines you set up there.
- **What is kept:** answers stay in memory for 5 minutes, so a repeated search sends nothing. They are not written to disk by the search plugin; `cacheTtlMs: 0` turns this off. Search results also appear in the conversation, which is saved with the session.
- **Pacing:** DuckDuckGo searches start at least 3 seconds apart, and it is left alone for 10 minutes after a refusal.
- **Changing it:** choose another provider under Plugins > Web search and fetch, or set `searchProvider` on the `web` row in a patch. A provider you already saved there takes precedence. The fallbacks apply only while DuckDuckGo is selected.

## Desktop app

The desktop app runs the `web` profile in its own window, so every web override above applies to it. One request remained: a remote image in a model reply was fetched as soon as the reply appeared. That shows your IP address to the image's server, and a prompt-injected reply could put conversation text in the image address.

- **Page policy:** in the desktop app, the page loads scripts, styles, images, fonts, frames, and data only from itself and from loopback addresses. A blocked image shows its placeholder instead. The host process, not the page, contacts your model provider, so the policy does not affect models.
- **Sidebar browser:** it is off in this profile. If you enable `ui-sidebar-browser`, also allow frames (`frame-src http: https:`) in the policy, because it shows each page in a frame.
- **Browser users:** `dsh web` in an ordinary browser sends no such policy, and remote images still load there.
- **Allowing remote content:** repeat the `web-runtime` row in a later patch layer without `contentSecurityPolicy`. A patch replaces the whole config, so keep the other values.
- **System webview:** the window uses the operating system's webview, whose own network activity these settings do not control.

## Checking for Outbound Requests

The privacy layers are a denylist: a plugin added by an upstream sync is on until a layer disables it. Two checks cover this.

`bun run test:enabled-plugins` needs no build. It compares the plugins that every shipped profile enables, and the enabled plugins whose configuration or source names a DeepSeek or China-hosted service, with the reviewed list in `scripts/enabled-plugins.baseline.json`. Anything new fails until someone disables it or accepts it with `--update`. It reads each plugin's own package, not the packages that one imports.

After `bun run build:binary`, `bun run test:no-callouts` boots `web` from the binary, once as `dsh web` and once as the desktop app starts it, and `acp`, `sdk`, `sdk-preset`, and `sdk-minimal` from source behind a recording proxy; CI runs it on every platform. It also answers one message in `headless` with a mock model and a `DEEPSEEK_API_KEY` in the environment. It covers the first 12 seconds after boot and that one message, and does not see connections that ignore the proxy variables, requests that need user interaction, or requests made by the page. For the desktop start it also checks that the page policy is sent.

Run source commands from the repository root: Bun reads `bunfig.toml` from the working directory, so a source run started elsewhere can query npm.

---

## Bundles Moved to On-Demand & Excluded from Packaged Assets

### Moved from `OPTIONAL_BUNDLES` to `ON_DEMAND_BUNDLES`

Updated `packages/util/official-bundles/src/bundles.ts`, removed dependencies from `apps/cli/package.json`, regenerated `packages/util/official-bundles/src/catalog.generated.ts`. `apps/cli/src/builtin-plugins.generated.ts` still lists the moved packages: the binary contains their code, but no profile mounts it. Only the packaged asset trees leave them out.

| Bundle package | Avoided external / China endpoints |
| --- | --- |
| `@deepseek-ai/dsh-experimental-voice-input-bundle` | `hf-mirror.com`, `huggingface.co` (SenseVoice speech-to-text model downloads) |
| `@deepseek-ai/dsh-read-aloud-bundle` | External text-to-speech services |
| `@deepseek-ai/dsh-experimental-cot-translation-bundle` | `edge.microsoft.com/translate/translatetext`, `translate.googleapis.com/translate_a/single` |
| `@deepseek-ai/dsh-client-ui-connectors` | External/China IM & SaaS connector UI (`feishu.cn`, `qq.com`, `wecom`, `dingtalk`, etc.) |
| `@deepseek-ai/dsh-client-ui-exec-host` | `npmmirror.com/mirrors/node` fallback Node download mirror (via `exec-host-ssh`) |
| `@deepseek-ai/dsh-experimental-liveshare` | External liveshare relay/session sharing |
| `@deepseek-ai/dsh-experimental-forge-bundle` | GitHub and GitLab hosts, once it is on ([details](#forge-plugins)) |

### Shipped, switched off

The compiled app carries the twelve bundles in `OPTIONAL_BUNDLES` and lists them under **Plugins → Experimental**. All are off until you switch them on, and enabling them needs no download. None contacts a service of its own; these are worth knowing before you enable one:

| Add-on | What it does with your data |
| --- | --- |
| Auto authorization review, Conversation-following titles | Send parts of the conversation to the model you configured |
| Timeline | Sends the conversation to the model you configured to write timed progress reports |
| Session auto-resume | Starts new model calls after a restart for sessions that were still working |
| DSH badge skill | Tells the agent to add a badge to pull requests that links to the DeepSeek repository and loads an image from `img.shields.io` |
| Custom plugin indexes | Reads only the index addresses you add |
| Browser | Runs the Chromium browser installed on this computer. It opens only pages on this computer until you turn off **Local only**, and asks before it opens a new site. Once you allow a public site, its pages, and JavaScript the agent runs in them, can send data to any public server ([details](#browser-add-on)) |
| Developer tools | Opens a NodeJS inspector on this computer only. While it is on, every program on this computer can run code inside the app, including commands the agent runs, so switch it off when you finish debugging. It records no requests until you turn on **Record Host fetch requests**; those records stay in memory and include credentials |

Office read-only preview runs the LibreOffice engine (`@deepseek-ai/libreoffice-kit`, MPL-2.0) on this computer. The desktop app and `dist/node_modules` contain the engine with its license notices; the standalone executable alone and the Docker images do not. A document cannot make the preview contact another computer: links to images, videos, templates and other files are removed before the engine reads it. Without that step the engine requests a linked video as soon as it draws the slide. PDF conversion, which the ordinary Office preview uses, sent no request for such documents on macOS. Step 7 of `test:clean-binary` opens and converts a presentation with links on each platform and fails if the engine requests one.

<a id="forge-plugins"></a>

**GitHub and GitLab plugins.** The compiled app contains the code of the forge plugins (`dsh-experimental-forge`, `dsh-experimental-forge-github`, `dsh-forge-gitlab`, `dsh-experimental-forge-session` and `dsh-experimental-client-ui-forge`), but no profile, preset or bundle in it names them, so they never start by themselves. They run when you install `dsh-experimental-forge-bundle`, or when another plugin mounts them. They make requests only through the `gh` and `glab` programs installed on this computer, with your sign-ins there. Once they run, the GitLab plugin asks `glab` for its sign-ins at start, which contacts every host `glab` is signed in to. The panel asks for the number of waiting reviews every few minutes, and for the status of a pull request while you look at it.

**New worktree control.** The compiled app also contains `dsh-client-ui-worktree`, the control that starts a new session in a Git worktree. No profile, preset or bundle in it names it, so it never starts by itself. It runs when you install `dsh-experimental-forge-bundle`, or when another plugin mounts it. It goes online when you start a session from a branch of a remote: Git then fetches that branch. In a partial clone, a Git older than 2.45 without the fix for `GIT_NO_LAZY_FETCH` ([versions](packages/experimental/worktree/README.md#known-limitations-and-deferred-work)) can also download missing files when it creates a worktree.

<a id="browser-add-on"></a>

**Browser add-on.** Chromium makes requests of its own, and neither `test:enabled-plugins` nor `test:no-callouts` can see them. Every connection of the browser goes through a proxy inside the app, which refuses public addresses, without looking up their names, until you allow a public site. In a 47-second run on macOS, Chrome asked for one name by itself, `www.gstatic.com`, once at start, and was refused. After you allow a public site, the browser can reach any public address, including Google's. Asking for access to a site looks up its name before you answer. A real-browser test (`packages/experimental/browser-cdp/tests/traffic.e2e.ts`) watches the sockets of every browser process for 12 seconds and fails on a public lookup or connection; CI does not run it. When you connect the add-on to a browser that is already running, these rules cover only the agent's own tabs, not the rest of that browser.

(Existing on-demand bundles `@deepseek-ai/dsh-subagent-claude-code` and `@deepseek-ai/dsh-subagent-codex` remain in `ON_DEMAND_BUNDLES`.)

### Excluded from Packaged Binary Assets (`scripts/package-builtin-assets.ts`)

`scripts/package-builtin-assets.ts` omits the following from `dist/node_modules/`:

- All packages in `ON_DEMAND_BUNDLES` (9 packages listed above).
- All packages in `CONNECTOR_BUNDLES` (7 packages):
  - `@deepseek-ai/dsh-feishu`
  - `@deepseek-ai/dsh-wecom`
  - `@deepseek-ai/dsh-dingtalk`
  - `@deepseek-ai/dsh-tencent-meeting`
  - `@deepseek-ai/dsh-notion`
  - `@deepseek-ai/dsh-tencent-docs`
  - `@deepseek-ai/dsh-linear`
- `vendor/im/` (e.g. `adapter-lark` / Feishu adapters).
- `packages/connector/*` except `packages/connector/cli-account` (`@deepseek-ai/dsh-cli-account`).
- `packages/experimental/` directories matching any of these 16 prefixes:
  `im-`, `translator`, `speech-to-text-`, `text-to-speech-`, `exec-host-ssh`, `liveshare`, `client-ui-connectors`, `client-ui-exec-host`, `client-ui-im-connector`, `client-ui-cot-translation`, `client-ui-voice-input`, `client-ui-read-aloud`, `client-ui-liveshare`, `cot-translation-bundle`, `voice-input-bundle`, `read-aloud-bundle`.

> **Note:** On incremental local rebuilds over an existing `dist/` directory, delete `dist/node_modules/@deepseek-ai` before running `scripts/package-builtin-assets.ts` so stale directories from prior builds are not retained.

---

## Audited Surfaces Confirmed Clean

- **Hardcoded IPs:** No public IPs in runtime code; matches were limited to CIDR blocklists (`packages/util/public-address/src/index.ts`), loopback addresses, lockfile versions, and SVG decimals.
- **Web & desktop HTML/theme assets:** No external font CDNs, `sendBeacon`, or remote analytics scripts in `apps/web/index.html`, `apps/desktop/ui/index.html`, or `ui-theme`.
- **Tauri desktop shell (`apps/desktop/src-tauri/`):** No updater endpoint or external telemetry calls. On macOS, the app, its sidecar, and its webview processes opened only loopback connections in the first 30 seconds after launch.

---

## How to Opt Back In

### Re-enabling disabled rows or defaults

Create a YAML patch overlay (for example `opt-in.patch.yml`) and pass it via `--patch opt-in.patch.yml` (or place equivalent overrides in your profile or home `cordis.patch.yml`). Because privacy overlays are applied before user layers, your entries win:

```yaml
# Example: re-enable DeepSeek account/LLM, registry probing, and hidden catalog providers
- id: deepseek-account
  disabled: false

- id: deepseek-auth
  disabled: false

- id: llm-deepseek
  disabled: false

- id: llm-deepseek-account
  disabled: false

- id: ui-settings-account
  disabled: false

# DeepSeek search in place of DuckDuckGo (needs deepseek-auth and a credential)
- id: web-search-deepseek
  disabled: false

- id: web
  config:
    searchProvider: deepseek-official
    fetchProvider: http

# Or keep DuckDuckGo and turn off its fallbacks
- id: web-search-keyless
  config:
    fallbacks: []

# Or search only through your own SearXNG server
- id: web-search-keyless
  config:
    searxngBaseURL: http://127.0.0.1:8888

- id: web
  config:
    searchProvider: searxng
    fetchProvider: http

- id: ui-plugin-manager
  config:
    registryProbeEnabled: true

- id: plugin-manager
  config:
    fallbackRegistries:
      - https://registry.npmmirror.com
    detailNpmFileSources:
      - jsdelivr
      - unpkg
      - npmmirror

- id: llm-pi-ai
  config:
    excludedCatalogProviders: []
```

### Installing moved on-demand or connector bundles

Install any removed bundle explicitly when needed:

```sh
dsh plugin install @deepseek-ai/dsh-feishu
dsh plugin install @deepseek-ai/dsh-experimental-voice-input-bundle
dsh plugin install @deepseek-ai/dsh-experimental-cot-translation-bundle
```

<a id="own-registry"></a>
### Use your own npm registry or plugin index

There is no DeepSeek plugin server. Official add-ons are `@deepseek-ai/*` npm packages, so a registry you run can replace npmjs for them.

**All plugins from your registry.** Open **Plugins → Plugin registry**, enter the address, such as `http://localhost:4873/` for a local [Verdaccio](https://verdaccio.org/), and save. It applies to the next installation, in the app and in `dsh plugin`, without a restart. When your registry fails or does not have a package, npmjs is not asked instead. For one command, `dsh plugin add <name> --registry=<url>` or `NPM_CONFIG_REGISTRY` takes precedence.

**Only DeepSeek's packages from a mirror.** Add a scope rule to `~/.npmrc` on the machine running the app. It takes precedence over every other registry setting, including the page above:

```ini
@deepseek-ai:registry=https://npm.example.com/
//npm.example.com/:_authToken=${NPM_TOKEN}
```

The token line is only for a registry that needs a login. Never put a login in the registry address.

**What your registry must hold.** Either let it fetch missing packages from npmjs, which Verdaccio does by default, or publish these to it:

- the plugins you install and their dependencies; an official add-on is requested at exactly the running DSH version;
- `@deepseek-ai/schemastery` with its dependencies `@deepseek-ai/cosmokit` and `@standard-schema/spec`, because every profile depends on it.

**Your own plugin index.** An index is a JSON file that lists plugins to browse. Switch on **Plugins → Custom plugin indexes**, open **Discover**, and add the address of an `index.json` or a Git repository. No index is configured by default, so nothing is requested until you add one. Create one from a list of package names and Git repositories with the [index generator](apps/plugin-market-generator/README.md); `--registry <url>` makes the listed plugins install from your registry. Opening an entry that names a GitHub or GitLab repository reads its README from that host; the public npm file CDNs stay off.

---

## Changed Files Index (vs `master`)

Lists the changes that affect behavior. Regenerated files, package READMEs, and expected-output updates in other specs are left out; `git diff master...privacy` shows everything.

| Category | File | Summary |
| --- | --- | --- |
| Privacy overlays | `packages/bundle/base/cordis.privacy.patch.yml` | Disables 12 rows; clears registries/CDNs; sets 17 `excludedCatalogProviders`; clears the default model and the DeepSeek auxiliary candidates; selects DuckDuckGo search |
| Privacy overlays | `packages/bundle/web-app/cordis.privacy.patch.yml` | Disables 9 UI/telemetry rows, including the official Models page; adds `ui-settings-endpoints` and `ui-settings-plugin-registry`; disables registry probing; sets the desktop page policy |
| Privacy overlays | `packages/bundle/sdk-minimal/cordis.privacy.patch.yml` | Disables 3 telemetry/extension rows; replaces `llm-deepseek` with `llm-pi-ai` and its 17 excluded providers |
| Privacy overlays | `packages/bundle/acp-app/cordis.privacy.patch.yml` | Clears the pinned DeepSeek route |
| Privacy overlays | `packages/bundle/sdk-app/cordis.privacy.patch.yml` | Disables `plugin-recommendations` |
| Presets | `packages/bundle/{web-app,sdk-preset}/presets/{chat,cordis}.patch.yml` | Neutral persona lines |
| Privacy overlays | `apps/desktop-host/cordis.privacy.patch.yml` | Disables `remote-config` |
| Bundle manifests & embedding | `packages/bundle/base/package.json` | Adds `cordis.privacy.patch.yml` to `files` and `dsh.bundle.patch` |
| Bundle manifests & embedding | `packages/bundle/web-app/package.json` | Adds `cordis.privacy.patch.yml` to `files` and `dsh.bundle.patch` |
| Bundle manifests & embedding | `packages/bundle/sdk-minimal/package.json` | Adds `cordis.privacy.patch.yml` to `files` and `dsh.bundle.patch` |
| Bundle manifests & embedding | `packages/bundle/{acp-app,sdk-app}/package.json` | Adds `cordis.privacy.patch.yml` to `files` and `dsh.bundle.patch` |
| Bundle manifests & embedding | `apps/desktop-host/package.json` | Adds `cordis.privacy.patch.yml` to `files` and `dsh.bundle.patch` |
| Bundle manifests & embedding | `packages/boot/app-boot/src/builtin-bundles.ts` | Embeds the `base` and `web-app` privacy overlays and the optional bundles, switched off, in the compiled binary |
| Bundle manifests & embedding | `packages/experimental/plugin-market-bundle/cordis.privacy.patch.yml` | Turns off npm file CDN lookups for index entries |
| New package | `packages/client/ui-settings-endpoints` | Vendor-neutral Models page |
| New package | `packages/client/ui-settings-plugin-registry` | Plugin registry page |
| Runtime code | `packages/boot/plugin-manager/src/index.ts` | Allows empty `detailNpmFileSources`; makes `registry` editable while running; lists embedded optional bundles |
| Runtime code | `packages/boot/plugin-market/src/index.ts` | Allows empty `detailNpmFileSources` |
| Runtime code | `packages/client/ui-plugin-manager/src/client/manager-store.ts` | A newly configured registry replaces the remembered default |
| Runtime code | `apps/cli/src/plugin.ts` | `dsh plugin` asks the registry saved for the profile |
| Runtime code | `packages/boot/plugin-manager/src/bundle-detail.ts` | Short-circuits CDN lookup when `npmFileSources` is empty |
| Runtime code | `packages/llm/llm/src/attribution.ts` | Neutral `agent-client` identity; omits empty URL from `User-Agent` |
| Runtime code | `apps/cli/src/profile-boot.ts` | Stops setting `DSH_USER_AGENT_SUFFIX` to `dsh-profile/<profile>` |
| Runtime code | `packages/llm/llm-deepseek/src/adapter.ts` | Strips `x-deepseek-harness-user-id`, `-session-id`, `-compact` headers |
| Runtime code | `packages/llm/llm-deepseek/src/listing.ts` | Uses local `CLIENT_LISTING_KEY = 'deepseek-harness'` for incoming `/models` JSON |
| Runtime code | `packages/llm/llm-pi-ai/src/config.ts` | Adds volatile `excludedCatalogProviders` config |
| Runtime code | `packages/llm/llm-pi-ai/src/index.ts` | Filters catalog providers unless explicitly configured in `profiles` or offered by a plugin |
| Runtime code | `packages/llm/llm-pi-ai/src/discovery.ts` | Removes OpenRouter `http-referer` and `x-title` headers |
| Runtime code | `packages/web/web-fetch-http/src/index.ts` | Changes `DEFAULT_USER_AGENT` to `agent-client/1.0` |
| Runtime code | `packages/web/web-search-deepseek/src/provider.ts` | Changes `USER_AGENT` to `agent-client/1.0` |
| Runtime code | `packages/web/web-deepseek-api/src/transport.ts` | Changes `USER_AGENT` to `agent-client/1.0` |
| Runtime code | `packages/web/web-deepseek-api/src/index.ts` | Changes `sendOriginalQuestion` default to `false` |
| Runtime code | `packages/web/web-search-keyless/` | New keyless search: DuckDuckGo, with five free services as rotating fallbacks |
| Runtime code | `packages/core/system-prompt/src/index.ts` | Uses pi's default opener and rules as the harness identity |
| Runtime code | `packages/acp/acp/src/index.ts` | Falls back to the default model selection instead of a DeepSeek route |
| Runtime code | `packages/sdk/{protocol,client,server}/src/` | Removes the DeepSeek default route; the server falls back to the default model selection |
| Runtime code | `packages/subagent/subagent-dsh-sdk/src/index.ts` | Requires an explicit `provider` and `model` |
| Runtime code | `python/sdk/src/deepseek_harness/{api,client}.py` | Removes the DeepSeek default route |
| Runtime code | `packages/llm/llm/src/index.ts` | Neutral message when no model is selected |
| Runtime code | `packages/mcp/mcp-client/src/oauth.ts` | Registers OAuth clients as `Agent Client` |
| Runtime code | `packages/bundle/web-app/src/index.ts`, `packages/host/frontend-static/src/index.ts` | Add the optional `contentSecurityPolicy` setting and send it with the page |
| Client UI | `packages/client/ui-settings-web-search/src/client/` | Explains when no search provider exists |
| Client UI | `packages/client/ui-message-feedback/src/client/locales.ts` | States that feedback stays on the device |
| Bundles & packaging | `packages/util/official-bundles/src/bundles.ts` | Moves 7 bundles from `OPTIONAL_BUNDLES` to `ON_DEMAND_BUNDLES` |
| Bundles & packaging | `packages/util/official-bundles/src/catalog.generated.ts` | Regenerated official bundle catalog |
| Bundles & packaging | `apps/cli/package.json` | Removes the 7 moved on-demand bundle dependencies |
| Build & constraints | `scripts/excluded-assets.ts` | Lists the on-demand, connector, IM, and external-calling experimental packages left out by `package-builtin-assets.ts` and `build-sidecar.ts` |
| Build & constraints | `bunfig.toml` | Turns off Bun's package auto-install, which queried npm during source runs |
| Build & constraints | `scripts/verify-no-callouts.ts` | `bun run test:no-callouts`: boots each profile, answers one message, and fails on any outbound request |
| Build & constraints | `scripts/verify-enabled-plugins.ts`, `scripts/enabled-plugins.baseline.json` | `bun run test:enabled-plugins`: fails on an enabled plugin or vendor reference nobody has reviewed |
| Build & constraints | `scripts/verify-fixes.ts` | Removed: it posted to `platform.deepseek.com` and nothing ran it |
| Build & constraints | `.github/workflows/ci.yml` | Runs `test:no-callouts` on every platform and `test:enabled-plugins` on Linux |
| Build & constraints | `.github/workflows/plugin-compat-publish.yml` | Skips publishing outside the upstream repository |
| Build & constraints | `scripts/check-workspace-constraints.ts` | Allowlists `cordis.privacy.patch.yml` for `@deepseek-ai/dsh-desktop-host` |
| Tests | `packages/bundle/base/tests/base.spec.ts` | Verifies base privacy overlay defaults |
| Tests | `packages/web/web-search-keyless/tests/keyless.spec.ts` | Covers result parsing, pacing, refusals, fallbacks, and registration |
| Tests | `packages/bundle/web-app/tests/privacy.spec.ts` | Verifies web-app privacy overlay defaults |
| Tests | `packages/bundle/sdk-minimal/tests/sdk-minimal.spec.ts` | Verifies sdk-minimal privacy overlay defaults |
| Tests | `packages/boot/plugin-manager/tests/bundle-detail.spec.ts` | Tests empty `detailNpmFileSources: []` |
| Tests | `packages/llm/llm/tests/attribution.spec.ts` | Updates expectations for neutral `agent-client` identity |
| Tests | `packages/llm/llm-deepseek/tests/adapter.spec.ts` | Verifies stripped `x-deepseek-harness-*` headers |
| Tests | `packages/llm/llm-deepseek/tests/dynamic-config.spec.ts` | Updates expectations for privacy defaults |
| Tests | `packages/llm/llm-deepseek/tests/loader-composition.spec.ts` | Updates expectations for privacy defaults |
| Tests | `packages/llm/llm-deepseek/tests/runtime.spec.ts` | Updates expectations for privacy defaults |
| Tests | `packages/llm/llm-pi-ai/tests/discovery.spec.ts` | Verifies omitted OpenRouter attribution headers |
| Tests | `packages/llm/llm-pi-ai/tests/dynamic-config.spec.ts` | Tests volatile `excludedCatalogProviders` filtering |
| Tests | `packages/util/official-bundles/tests/official-bundles.spec.ts` | Verifies moved `ON_DEMAND_BUNDLES` classification |
| Tests | `packages/web/web-deepseek-api/tests/search.spec.ts` | Verifies `sendOriginalQuestion: false` default |
| Tests | `packages/experimental/translator/tests/deepseek.spec.ts` | Updates expectations for stripped headers/identity |
| Documentation | `AGENTS.md` | Updates privacy branch summary |
| Documentation | `PRIVACY.md` | This changelog and reference |
