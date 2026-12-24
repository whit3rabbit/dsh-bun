---
description: "ctx.web 的免账号、免密钥网页搜索：优先使用 DuckDuckGo，以五个免费服务为后备，可使用自己的 SearXNG 服务器，并说明请求节奏。"
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-keyless

[English](README.md) | 中文

## 摘要

借助 `dsh-web-search-keyless`，harness 无需账号或 API 密钥即可通过 web 服务（`ctx.web`）搜索网页。它先询问 DuckDuckGo；当 DuckDuckGo 拒绝、失败或排队过长时，改用 Parallel、Exa、Firecrawl、Keenable 与 Tavily 的免费匿名服务。每个被询问的服务都会收到搜索词。搜索词不得发送给这些公司时，可改为通过你指定的 SearXNG 服务器搜索。大量使用时，应选择需要密钥的提供方。面向模型的 `web_search` 工具位于 `dsh-tool-web`，由它渲染来源。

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
| `parallel`、`exa`、`firecrawl`、`keenable`、`tavily` | 仅该服务 |
| `searxng` | 仅 `searxngBaseURL` 指定的服务器；设置该字段后才会注册 |

后备服务只属于 `duckduckgo`。选择任何其他提供方（无论来自本包还是其他包）时，搜索词都不会发送给它们。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `fallbacks` | `[parallel, exa, firecrawl, keenable, tavily]` | 在 DuckDuckGo 之后轮流使用的服务；`[]` 表示仅使用 DuckDuckGo |
| `searxngBaseURL` | 空 | SearXNG 服务器首页地址；设置后增加 `searxng` 提供方 |
| `region` | 空 | DuckDuckGo 地区代码，例如 `us-en`；为空时由 DuckDuckGo 选择 |
| `safeSearch` | `moderate` | DuckDuckGo 的成人内容过滤：`strict`、`moderate` 或 `off` |
| `timeoutMs` | `15,000` | 单次搜索请求的时限 |
| `minIntervalMs` | `3,000` | 两次 DuckDuckGo 请求开始之间的最短间隔 |
| `fallbackIntervalMs` | `2,000` | 每个后备服务以及 SearXNG 的同类间隔 |
| `maxWaitMs` | `10,000` | 等待某个服务的最长时间，超过后询问下一个服务 |
| `cooldownMs` | `600,000` | DuckDuckGo 拒绝后不再询问它的时长 |
| `fallbackCooldownMs` | `60,000` | 每个后备服务以及 SearXNG 的同类时长 |
| `cacheTtlMs` | `300,000` | 从内存重复返回同一答案的时长；`0` 表示每次都重新询问 |
| `cacheMaxEntries` | `50` | 每个提供方保留的答案数量 |

### 自己的 SearXNG 服务器

[SearXNG](https://docs.searxng.org/) 把每个搜索词转给其管理员选择的搜索引擎，因此这些引擎看到的是服务器的地址，而不是你的地址。指定服务器并选择它：

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: searxng
- name: '@deepseek-ai/dsh-web-search-keyless'
  config:
    searxngBaseURL: http://127.0.0.1:8888
```

服务器必须允许 JSON 应答，而 SearXNG 默认关闭它：请在其 `settings.yml` 的 `search.formats` 中加入 `json`。若启用了 `limiter`，请把本机地址加入 `limiter.toml` 的 `pass_ip`。服务器失败时搜索即失败，不会询问其他服务。不建议使用公共服务器：它们大多拒绝 JSON 请求，且运营者能够读取搜索词。

地址必须是不含用户名和密码的 `http` 或 `https` 地址，且服务器不得重定向搜索请求。其他地址会使插件在启动时停止。仅当服务器位于本机或你信任的网络时才使用 `http`。

### 请求节奏

这些服务会拒绝突发请求，DuckDuckGo 的拒绝可能持续半小时以上。`web_search` 可一次发送十个查询，因此发往每个服务的请求都会拉开间隔。按默认值，DuckDuckGo 在九秒内承担十个查询中的四个，其余由后备服务承担。

后备服务轮流使用：每次需要后备的搜索都从下一个服务开始，该服务也失败时再转向其后的服务，从而把负载分摊到各自独立的限额上。

某个服务拒绝后，在冷却时间结束前不再询问它；若它发送了 `Retry-After`，则以该时间为准。已在等待它的搜索会转向下一个服务。不同的 harness 进程不共享该状态。

后备服务按 IP 地址限制匿名使用，并可能调整限额。Exa 公开的服务器代码默认每秒 2 次、每天 50 次搜索；Firecrawl 采用每日限额。Tavily 未公布其限额；在一次测试中，它拒绝了半小时内的第五次搜索，并要求十分钟内不再询问。

### 重复搜索

在 `cacheTtlMs` 内再次收到相同的搜索词时，每个提供方会重复之前的答案，从而节省服务的限额。答案只保存在 harness 进程的内存中，不会写入磁盘。失败和空结果不会保留。使用 `duckduckgo` 时，来自后备服务的答案同样会被重复。

### 搜索返回什么

DuckDuckGo 返回一页约十个带摘要的来源；广告、重复项以及指向其自身页面的链接会被略去。后备服务返回约十个来源，SearXNG 往往更多，部分带有较长的摘录，由 `dsh-tool-web` 缩短。报告无匹配的页面返回空列表，且不会询问后备服务。SearXNG 没有找到结果并报告有引擎未应答时，搜索会失败并列出这些引擎。

### 失败

失败会抛出 `WebError`。`WEB_ABORTED` 表示取消。其余情况均为 `WEB_PROVIDER_ERROR`；所有服务都失败时，消息会列出每个原因。

请求携带 `User-Agent` `agent-client/1.0`，不含会话、模型或用户标识。Keenable 还要求提供应用名称，收到的是 `agent-client`。Tavily 要求一个请求免密钥访问的请求头。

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
