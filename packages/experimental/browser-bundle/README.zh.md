---
description: "让智能体在已安装的 Chromium 浏览器中打开并操作网页。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-browser-bundle

[English](README.md) | 中文

## 概述

在插件页面为智能体提供浏览器。此组合包挂载浏览器使用注册、[内置浏览器](../browser-cdp/README.zh.md)及其[侧边栏面板](../client-ui-browser-cdp/README.zh.md)。它随 Web 和 Desktop 提供，默认关闭，不附带运行时，需要已安装的 Chrome、Edge、Brave 或 Chromium。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

打开**插件**并开启**浏览器**。此后智能体可以打开此电脑上的网站。要允许它请求其他网站，请在组合包的**设置**标签页中关闭**仅限本机**，设置会写入 profile 的 `cordis.patch.yml`。[该处没有对应字段的设置](../browser-cdp/README.zh.md#use-this-package)（例如 `disableChromiumSandbox`）写在同一条目中：

```yaml
- id: browser-cdp
  config:
    disableChromiumSandbox: true
```

内置 `chat` 预设不提供浏览器工具。其他浏览器提供方不能与此组合包同时运行；第二个会启动失败。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

[`cordis.patch.yml`](cordis.patch.yml) 插入三个 Host 条目。其工具注册在全局工具层，因此没有自有工具列表的预设都会获得它们。后续 profile 补丁可以按 id 覆盖这些条目。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [内置浏览器](../browser-cdp/README.zh.md)——网站规则、配置和限制。
- [浏览器使用](../../../docs/subsystems/browser-use.zh.md)——其他提供方。

-----

<a id="model-experience"></a>
## 模型体验

间接影响，通过[内置浏览器](../browser-cdp/README.zh.md)贡献指引、工具和结果。

#### KV Cache 影响

此配置层不直接添加请求内容。切换组合包会改变工具列表，使运行中会话已缓存的前缀失效一次。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- [内置浏览器的限制](../browser-cdp/README.zh.md#known-limitations-and-deferred-work)同样适用。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
