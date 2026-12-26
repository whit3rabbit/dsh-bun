---
description: "智能体在内置浏览器中打开新网站前，在对话中征求同意。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-browser-cdp

[English](README.md) | 中文

## 概述

此客户端插件在输入框上方的共享批准卡片中显示[内置浏览器](../browser-cdp/README.zh.md)的网站请求。卡片会写明网站，在其地址位于你的电脑或网络时加以说明，并在宿主可以保存时提供长期有效的回答。文本和决定都由宿主负责。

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

[浏览器组合包](../browser-bundle/README.zh.md)挂载此插件。没有它时，请求会显示为带有相同答案的普通问题。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

此插件在通用问题表单之前添加一个 `conversation.composer` 条目，只处理 id 属于浏览器的单个问题。它通过待回答的问题作答，因此取消和截止时间仍由[问题服务](../../interaction/user-questions/README.zh.md)负责。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [批准卡片](../../client/ui-approval/README.zh.md)——共享的呈现方式。
- [网站策略](../browser-cdp/README.zh.md#use-this-package)——回答所允许的内容。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包只在浏览器中呈现批准请求，不注册任何面向模型的内容。

#### KV Cache 影响

无；显示请求不会改变模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅支持英文和中文** — 宿主只提供两种语言的文本，因此其他界面语言显示英文问题。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
