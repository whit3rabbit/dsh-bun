---
description: "Web search for ctx.web without an account or key: DuckDuckGo first, four free services as fallbacks, and how requests are paced."
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-keyless

English | [中文](README.zh.md)

## Summary

With `dsh-web-search-keyless`, the harness can search the web through the web service (`ctx.web`) without an account, API key, or local service. It asks DuckDuckGo first and moves on to the free anonymous tiers of Parallel, Exa, Firecrawl, and Keenable when DuckDuckGo refuses, fails, or has a long queue. Every service asked receives the query. Choose a keyed or self-hosted provider for heavy use or for queries that must not reach these companies. The model-facing `web_search` tool lives in `dsh-tool-web`, which renders the sources.

## Table of Contents

- [Use this package](#use-this-package)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin beside the web service and select a provider.

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: duckduckgo
- name: '@deepseek-ai/dsh-web-search-keyless'
```

| Provider | What it asks |
|---|---|
| `duckduckgo` | DuckDuckGo, then the configured `fallbacks` |
| `parallel`, `exa`, `firecrawl`, `keenable` | That service only |

Fallbacks belong to `duckduckgo`. Selecting any other provider, here or from another package, never sends its queries to them.

| Field | Default | Meaning |
|---|---|---|
| `fallbacks` | `[parallel, exa, firecrawl, keenable]` | Services that take turns after DuckDuckGo; `[]` uses DuckDuckGo alone |
| `region` | empty | DuckDuckGo region code such as `us-en`; empty lets DuckDuckGo choose |
| `safeSearch` | `moderate` | DuckDuckGo's adult-content filter: `strict`, `moderate`, or `off` |
| `timeoutMs` | `15,000` | Limit on one search request |
| `minIntervalMs` | `3,000` | Shortest time between the starts of two DuckDuckGo requests |
| `fallbackIntervalMs` | `2,000` | The same for each fallback |
| `maxWaitMs` | `10,000` | Longest wait for a service's turn before the next one is asked |
| `cooldownMs` | `600,000` | How long DuckDuckGo is left alone after refusing |
| `fallbackCooldownMs` | `60,000` | The same for each fallback |

### Pacing

These services refuse bursts, and a refusal by DuckDuckGo can last more than half an hour. `web_search` can send ten queries together, so requests to each service are spaced out. With the defaults, DuckDuckGo takes four of ten queries over nine seconds and the fallbacks take the rest.

The fallbacks rotate: each search that needs one starts at the next service, and moves on when that service also fails. This spreads the load over their separate allowances.

After a refusal, a service is not asked again until its cooldown ends or, when it sends `Retry-After`, until that time passes. Searches already waiting for it move on. Separate harness processes do not share this state.

The fallbacks limit anonymous use by IP address and can change those limits. Exa's published server code defaults to 2 searches a second and 50 a day; Firecrawl applies daily limits.

### What a search returns

DuckDuckGo returns one page of about ten sources with snippets; ads, duplicates, and links to its own pages are left out. The fallbacks return about ten sources, some with longer excerpts, which `dsh-tool-web` shortens. A page that reports no matches returns an empty list, and no fallback is asked.

### Failures

Failures throw `WebError`. `WEB_ABORTED` reports cancellation. `WEB_PROVIDER_ERROR` covers everything else; when every service fails, its message names each reason.

Requests carry the `User-Agent` `agent-client/1.0` and no session, model, or user identifier. Keenable also requires an app name and receives `agent-client`.

<a id="further-exploration"></a>
## Further Exploration

- [dsh-web](../web/README.md): provider selection and the shared result limits.
- [dsh-tool-web](../tool-web/README.md): the model-facing search tool.

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-tool-web`, which renders the titles, addresses, snippets, and failure messages this provider returns.

#### KV Cache effect

No direct invalidation; the named consumer owns any request-prefix changes.

## Known Limitations and Deferred Work

- DuckDuckGo's HTML page is not a documented API. A format change makes its searches fail with an error that says so, and the fallbacks take over.
- A search result does not say which service answered; the log records refusals.

<a id="dev-note"></a>
### Dev Note

None.
