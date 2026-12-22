---
description: "ctx.web 的免账号、免密钥网页搜索：优先使用 DuckDuckGo，以四个免费服务为后备，并说明请求节奏。"
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-keyless

[English](README.md) | 中文

## 摘要

借助 `dsh-web-search-keyless`，harness 无需账号、API 密钥或本地服务即可通过 web 服务（`ctx.web`）搜索网页。它先询问 DuckDuckGo；当 DuckDuckGo 拒绝、失败或排队过长时，改用 Parallel、Exa、Firecrawl 与 Keenable 的免费匿名服务。每个被询问的服务都会收到搜索词。大量使用，或搜索词不得发送给这些公司时，应选择需要密钥或自行托管的提供方。面向模型的 `web_search` 工具位于 `dsh-tool-web`，由它渲染来源。

## 目录

- [使用本包](#use-this-package)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 web 服务旁挂载本插件并选择提供方。

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: duckduckgo
- name: '@deepseek-ai/dsh-web-search-keyless'
```

| 提供方 | 询问对象 |
|---|---|
| `duckduckgo` | 先 DuckDuckGo，再按配置的 `fallbacks` |
| `parallel`、`exa`、`firecrawl`、`keenable` | 仅该服务 |

后备服务只属于 `duckduckgo`。选择任何其他提供方（无论来自本包还是其他包）时，搜索词都不会发送给它们。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `fallbacks` | `[parallel, exa, firecrawl, keenable]` | 在 DuckDuckGo 之后轮流使用的服务；`[]` 表示仅使用 DuckDuckGo |
| `region` | 空 | DuckDuckGo 地区代码，例如 `us-en`；为空时由 DuckDuckGo 选择 |
| `safeSearch` | `moderate` | DuckDuckGo 的成人内容过滤：`strict`、`moderate` 或 `off` |
| `timeoutMs` | `15,000` | 单次搜索请求的时限 |
| `minIntervalMs` | `3,000` | 两次 DuckDuckGo 请求开始之间的最短间隔 |
| `fallbackIntervalMs` | `2,000` | 每个后备服务的同类间隔 |
| `maxWaitMs` | `10,000` | 等待某个服务的最长时间，超过后询问下一个服务 |
| `cooldownMs` | `600,000` | DuckDuckGo 拒绝后不再询问它的时长 |
| `fallbackCooldownMs` | `60,000` | 每个后备服务的同类时长 |

### 请求节奏

这些服务会拒绝突发请求，DuckDuckGo 的拒绝可能持续半小时以上。`web_search` 可一次发送十个查询，因此发往每个服务的请求都会拉开间隔。按默认值，DuckDuckGo 在九秒内承担十个查询中的四个，其余由后备服务承担。

后备服务轮流使用：每次需要后备的搜索都从下一个服务开始，该服务也失败时再转向其后的服务，从而把负载分摊到各自独立的限额上。

某个服务拒绝后，在冷却时间结束前不再询问它；若它发送了 `Retry-After`，则以该时间为准。已在等待它的搜索会转向下一个服务。不同的 harness 进程不共享该状态。

后备服务按 IP 地址限制匿名使用，并可能调整限额。Exa 公开的服务器代码默认每秒 2 次、每天 50 次搜索；Firecrawl 采用每日限额。

### 搜索返回什么

DuckDuckGo 返回一页约十个带摘要的来源；广告、重复项以及指向其自身页面的链接会被略去。后备服务返回约十个来源，部分带有较长的摘录，由 `dsh-tool-web` 缩短。报告无匹配的页面返回空列表，且不会询问后备服务。

### 失败

失败会抛出 `WebError`。`WEB_ABORTED` 表示取消。其余情况均为 `WEB_PROVIDER_ERROR`；所有服务都失败时，消息会列出每个原因。

请求携带 `User-Agent` `agent-client/1.0`，不含会话、模型或用户标识。Keenable 还要求提供应用名称，收到的是 `agent-client`。

<a id="further-exploration"></a>
## 进一步探索

- [dsh-web](../web/README.zh.md): 提供方选择与共享的结果上限。
- [dsh-tool-web](../tool-web/README.zh.md): 面向模型的搜索工具。

<a id="model-experience"></a>
## 模型体验

间接地，通过 `dsh-tool-web`：该工具渲染本提供方返回的标题、地址、摘要与失败消息。

#### KV Cache 影响

不会直接导致 KV Cache 失效；请求前缀变更由上述消费方负责。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- DuckDuckGo 的 HTML 页面不是有文档的 API。格式变化会使其搜索失败并给出说明，随后由后备服务接替。
- 搜索结果不注明由哪个服务作答；日志会记录拒绝情况。

<a id="dev-note"></a>
### 开发备注

无。
