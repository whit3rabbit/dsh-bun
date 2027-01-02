---
description: "在侧边栏中显示内置浏览器，在智能体打开新网站前征求同意，并编辑其设置。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-browser-cdp

[English](README.md) | 中文

## 概述

此插件是[内置浏览器](../browser-cdp/README.zh.md)的 Web UI。侧边栏面板实时显示智能体的标签页，你可以在其中点击和输入。打开新网站的请求显示在输入框上方的共享批准卡片中。设置表单用于编辑网站规则和浏览器的选择。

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

**面板。** 智能体打开页面时，**智能体浏览器**会在右侧边栏中打开；也可以从侧边栏的 **+** 菜单打开。它有自己的标签栏、地址栏，以及后退、前进和重新加载按钮。调整面板大小时页面尺寸不变，画面会缩放；**让页面适应面板大小**会让页面采用面板的尺寸。你输入的地址与智能体遵循相同的网站规则。你选择的标签页会保持显示，直到智能体切换标签页。切换标签页时，面板会清除上一页的地址草稿，并忽略该页尚未返回的操作结果。

**选取元素。** 工具栏中的指针按钮可让你向智能体指明所说的内容。鼠标下的元素会显示带有名称的边框，点击即可将其添加到消息中：供浏览器工具使用的句柄、类型和大小、CSS 选择器，以及网页地址。使用键盘时，Tab 在页面中移动，Enter 选取当前焦点所在的元素，Escape 取消。在此期间，页面不会收到点击和文本；在你发送消息之前，不会发送任何内容。名称和地址来自页面，因此会缩短为一行，标记为数据，并且不能指向技能或其他会话。

**批准卡片。** 卡片会写明网站，在其地址位于你的电脑或网络时加以说明，并在宿主可以保存时提供长期有效的回答。文本和决定都由宿主负责。页面的 `confirm` 对话框使用同一卡片，但没有长期有效的回答。`prompt` 对话框使用带有文本框的普通问题表单。

**设置。** 表单位于**插件 › 浏览器**的**设置**标签页。更改窗口、程序或调试地址会关闭已打开的智能体浏览器。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本包分为宿主和客户端两部分，各有独立的 TypeScript 项目。[宿主部分](src/index.ts)将 `ctx.browserCdp` 以 Remote 方法和标签页变化流的形式提供给客户端。[客户端部分](src/client/mount.ts)注册面板、卡片和表单。每个显示的标签页使用一个 WebSocket 传输画面和输入（[`page-connection.ts`](src/client/page-connection.ts)），它会重新连接，直到标签页消失。每次连接后，面板都会丢弃输入，直到绘制出该连接的第一帧画面。

客户端部分在通用问题表单之前添加一个 `conversation.composer` 条目，只处理 id 属于浏览器的单个批准问题。它通过待回答的问题作答，因此取消和截止时间仍由[问题服务](../../interaction/user-questions/README.zh.md)负责。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [右侧边栏](../../client/ui-sidebar-right/README.zh.md)——面板所在的位置。
- [批准卡片](../../client/ui-approval/README.zh.md)——共享的呈现方式。
- [网站策略](../browser-cdp/README.zh.md#use-this-package)——回答所允许的内容。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包只向用户呈现浏览器、批准请求和设置，不注册任何面向模型的内容。

#### KV Cache 影响

无；显示浏览器或请求不会改变模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **问题仅支持英文和中文** — 宿主只提供两种语言的文本，因此其他界面语言显示英文问题。
- **显示的是画面，不是页面** — 无法选择画面中的文本，屏幕阅读器也无法读取。
- **原生控件** — 展开的选择列表、文件对话框或日期选择器不会出现在画面中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
