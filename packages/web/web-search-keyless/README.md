---
description: "Web search for ctx.web without an account or key: DuckDuckGo first, five free services as fallbacks, your own SearXNG server, and how requests are paced."
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-keyless

English | [中文](README.zh.md)

## Summary

With `dsh-web-search-keyless`, the harness can search the web through the web service (`ctx.web`) without an account or API key. It asks DuckDuckGo first and moves on to the free anonymous tiers of Parallel, Exa, Firecrawl, Keenable, and Tavily when DuckDuckGo refuses, fails, or has a long queue. Every service asked receives the query. For queries that must not reach these companies, it can search through a SearXNG server that you name instead. Choose a keyed provider for heavy use. The model-facing `web_search` tool lives in `dsh-tool-web`, which renders the sources.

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
| `parallel`, `exa`, `firecrawl`, `keenable`, `tavily` | That service only |
| `searxng` | The server at `searxngBaseURL` only; registered when that field is set |

Fallbacks belong to `duckduckgo`. Selecting any other provider, here or from another package, never sends its queries to them.

| Field | Default | Meaning |
|---|---|---|
| `fallbacks` | `[parallel, exa, firecrawl, keenable, tavily]` | Services that take turns after DuckDuckGo; `[]` uses DuckDuckGo alone |
| `searxngBaseURL` | empty | Address of a SearXNG server's start page; adds the `searxng` provider |
| `region` | empty | DuckDuckGo region code such as `us-en`; empty lets DuckDuckGo choose |
| `safeSearch` | `moderate` | DuckDuckGo's adult-content filter: `strict`, `moderate`, or `off` |
| `timeoutMs` | `15,000` | Limit on one search request |
| `minIntervalMs` | `3,000` | Shortest time between the starts of two DuckDuckGo requests |
| `fallbackIntervalMs` | `2,000` | The same for each fallback and for SearXNG |
| `maxWaitMs` | `10,000` | Longest wait for a service's turn before the next one is asked |
| `cooldownMs` | `600,000` | How long DuckDuckGo is left alone after refusing |
| `fallbackCooldownMs` | `60,000` | The same for each fallback and for SearXNG |
| `cacheTtlMs` | `300,000` | How long an answer is repeated from memory; `0` asks every time |
| `cacheMaxEntries` | `50` | Answers each provider keeps |

### Your own SearXNG server

[SearXNG](https://docs.searxng.org/) passes each query to the search engines its administrator chose, so they see the server's address instead of yours. Name the server and select it:

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: searxng
- name: '@deepseek-ai/dsh-web-search-keyless'
  config:
    searxngBaseURL: http://127.0.0.1:8888
```

The server must allow JSON answers, which SearXNG turns off by default: add `json` to `search.formats` in its `settings.yml`. If its `limiter` is on, add this computer's address to `pass_ip` in `limiter.toml`. When the server fails, the search fails; no other service is asked. Public servers are a poor choice: most refuse JSON requests, and their operators can read the queries.

The address must be `http` or `https` without a user name or password, and the server must not redirect searches. Any other address stops the plugin at startup. Use `http` only for a server on this computer or on a network you trust.

### Pacing

These services refuse bursts, and a refusal by DuckDuckGo can last more than half an hour. `web_search` can send ten queries together, so requests to each service are spaced out. With the defaults, DuckDuckGo takes four of ten queries over nine seconds and the fallbacks take the rest.

The fallbacks rotate: each search that needs one starts at the next service, and moves on when that service also fails. This spreads the load over their separate allowances.

After a refusal, a service is not asked again until its cooldown ends or, when it sends `Retry-After`, until that time passes. Searches already waiting for it move on. Separate harness processes do not share this state.

The fallbacks limit anonymous use by IP address and can change those limits. Exa's published server code defaults to 2 searches a second and 50 a day; Firecrawl applies daily limits. Tavily does not publish its limit; in a test it refused the fifth search within half an hour and asked to be left alone for ten minutes.

### Repeated searches

Each provider repeats its answer when the same query comes again within `cacheTtlMs`, which saves the service's allowance. Answers stay in the memory of the harness process and are never written to disk. Failures and empty results are not kept. With `duckduckgo`, an answer that came from a fallback is repeated too.

### What a search returns

DuckDuckGo returns one page of about ten sources with snippets; ads, duplicates, and links to its own pages are left out. The fallbacks return about ten sources and SearXNG often more, some with longer excerpts, which `dsh-tool-web` shortens. A page that reports no matches returns an empty list, and no fallback is asked. When SearXNG finds nothing and reports engines that did not answer, the search fails and names them.

### Failures

Failures throw `WebError`. `WEB_ABORTED` reports cancellation. `WEB_PROVIDER_ERROR` covers everything else; when every service fails, its message names each reason.

Requests carry the `User-Agent` `agent-client/1.0` and no session, model, or user identifier. Keenable also requires an app name and receives `agent-client`. Tavily requires a header that asks for keyless access.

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
