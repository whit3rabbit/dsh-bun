---
description: "ctx.web 的 DuckDuckGo 搜索后端：部署如何在没有账号或密钥的情况下挂载网页搜索，以及它如何失败。"
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-duckduckgo

[English](README.md) | 中文

## 摘要

借助 `dsh-web-search-duckduckgo`，harness 无需账号、API 密钥或本地服务即可通过 web 服务（`ctx.web`）搜索网页。它读取 DuckDuckGo 的 HTML 结果页，返回标题、地址与摘要。DuckDuckGo 会收到每个搜索词，并可能拒绝过于频繁的搜索，因此大量自动化使用应选择需要密钥或自行托管的提供方。面向模型的 `web_search` 工具位于 `dsh-tool-web`，由它渲染本提供方的来源。

## 目录

- [使用本包](#use-this-package)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 web 服务旁挂载本提供方。它以 `duckduckgo` 注册；当它是唯一可用的搜索提供方，或 `searchProvider` 选择它时，web 服务会使用它。

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: duckduckgo
- name: '@deepseek-ai/dsh-web-search-duckduckgo'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `region` | 空 | DuckDuckGo 地区代码，例如 `us-en`；为空时由 DuckDuckGo 选择 |
| `safeSearch` | `moderate` | 成人内容过滤：`strict`、`moderate` 或 `off` |
| `timeoutMs` | `15,000` | 单次搜索请求的时限 |
| `minIntervalMs` | `2,000` | 两次请求开始之间的最短间隔；`0` 关闭该间隔 |

### 搜索返回什么

一次请求返回一页约十个来源。广告、重复项以及指向 DuckDuckGo 自身页面的链接会被略去。报告无匹配的页面返回空列表。

### 失败

失败会抛出 `WebError`。`WEB_ABORTED` 表示取消。`WEB_PROVIDER_ERROR` 涵盖网络失败、超时、HTTP 错误、没有可读结果的页面，以及 DuckDuckGo 针对自动化流量的质询页。本提供方不会重试，也不会应答质询。

DuckDuckGo 会拒绝突发请求，且拒绝可能持续数分钟。`web_search` 可一次发送多达十个查询，因此本提供方以 `minIntervalMs` 为间隔依次启动它们。不同的 harness 进程不共享该间隔。

请求携带产品 `User-Agent` `agent-client/1.0`。在每次试验中，DuckDuckGo 都以质询页回应浏览器 `User-Agent`。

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

- 该 HTML 页面不是有文档的 API。格式变化会使搜索失败，错误消息会说明这一点。

<a id="dev-note"></a>
### 开发备注

无。
