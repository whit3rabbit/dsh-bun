---
description: "DuckDuckGo search backend for ctx.web: how deployments mount web search without an account or key, and how it fails."
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-duckduckgo

English | [中文](README.zh.md)

## Summary

With `dsh-web-search-duckduckgo`, the harness can search the web through the web service (`ctx.web`) without an account, API key, or local service. It reads DuckDuckGo's HTML results page and returns titles, addresses, and snippets. DuckDuckGo receives every query and can refuse frequent searches, so choose a keyed or self-hosted provider for heavy automated use. The model-facing `web_search` tool lives in `dsh-tool-web`, which renders this provider's sources.

## Table of Contents

- [Use this package](#use-this-package)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the provider beside the web service. It registers as `duckduckgo`; the web service uses it when it is the only usable search provider, or when `searchProvider` selects it.

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: duckduckgo
- name: '@deepseek-ai/dsh-web-search-duckduckgo'
```

| Field | Default | Meaning |
|---|---|---|
| `region` | empty | DuckDuckGo region code such as `us-en`; empty lets DuckDuckGo choose |
| `safeSearch` | `moderate` | Adult-content filter: `strict`, `moderate`, or `off` |
| `timeoutMs` | `15,000` | Limit on one search request |
| `minIntervalMs` | `2,000` | Shortest time between the starts of two requests; `0` disables the pacing |

### What a search returns

One request returns one page of about ten sources. Ads, duplicates, and links to DuckDuckGo's own pages are left out. A page that reports no matches returns an empty list.

### Failures

Failures throw `WebError`. `WEB_ABORTED` reports cancellation. `WEB_PROVIDER_ERROR` covers a network failure, a timeout, an HTTP error, a page without readable results, and DuckDuckGo's challenge page for automated traffic. The provider does not retry or answer the challenge.

DuckDuckGo refuses bursts, and a refusal can last several minutes. `web_search` can send up to ten queries together, so the provider starts them `minIntervalMs` apart. Separate harness processes do not share this pacing.

The request carries the product `User-Agent` `agent-client/1.0`. DuckDuckGo answered a browser `User-Agent` with the challenge page in every trial.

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

- The HTML page is not a documented API. A format change makes searches fail with an error that says so.

<a id="dev-note"></a>
### Dev Note

None.
