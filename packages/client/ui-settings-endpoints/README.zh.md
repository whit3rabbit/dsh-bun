---
description: "设置中不绑定厂商的模型页：本地服务器、网关和托管服务商、其 API 密钥与模型，以及默认模型。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-endpoints

[English](README.md) | 中文

## 概述

打开**设置 → 模型**，即可连接本机上的模型服务器、OpenRouter 等网关或托管服务商，选择要使用的模型，并设置新会话使用的模型。隐私构建用本页取代 [`ui-settings-models`](../ui-settings-models/README.zh.md)，页面不含任何厂商账号或登录流程。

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

没有保存端点且没有可用模型时，应用会弹出提示并引导到此表单；选择**稍后**可关闭。如果插件有自己的模型添加页面，可以改为[指定该页面](#name-the-first-run-page)。

选择**添加端点**，然后选择**服务**：

| 服务 | 需要填写 |
| --- | --- |
| **自定义：** OpenAI 兼容（Chat Completions 或 Responses） | 包含版本路径的 Base URL（例如 `http://localhost:11434/v1`）、API 密钥（如果服务器需要），以及至少一个模型。表单默认选中 Chat Completions，大多数本地服务器和网关都使用该协议。 |
| **自定义：** Anthropic 兼容（Messages） | 不含 `/v1` 的 Base URL、API 密钥，以及至少一个模型。 |
| **本地服务器** | 至少一个模型。名称和该服务器的常用地址已填好；如果你的地址不同，请修改。 |
| **网关、托管服务** | API 密钥；如果应用没有附带该服务的模型列表，还需至少一个模型。已知密钥页面时，会显示其链接。 |

OpenAI 和 Anthropic 始终列出。其他具名服务由插件通过 [`ctx.piAiProviders.offer()`](../../llm/llm-pi-ai/README.zh.md#offer-providers-for-configuration) 添加；选择其中一项只会填写表单。需要填写地址的服务可以重复添加。

**获取模型**向服务器请求其模型列表，也可以手动输入 ID。对于自定义服务器，或列出的、通常不需要密钥的服务器，请将 **API 密钥**留空：端点会以 `keyless: true` 保存，请求不携带密钥。列出的服务仍会使用已保存在其名称下的密钥。由早期版本以密钥 `none` 保存的端点会继续发送该值。在 `cordis.patch.yml` 中配置且没有密钥的端点（例如通过请求头登录的端点），编辑时无需填写密钥。

兼容端点的每个模型都有上下文窗口、最大输出，以及图片和推理强度开关。服务器没有报告的上限，会在模型 ID 匹配时从已安装的 OpenAI 和 Anthropic 目录复制。其他模型的上下文窗口为 128,000 token，或该服务的提供信息所给出的大小。如果服务器的上限不同，请改正，因为应用按此数值压缩对话。本地服务器加载模型时使用的上下文往往小于模型支持的上限。两个上限都接受 `32768`、`128K`、`1M` 等写法，其中 K 为 1,000，M 为 1,000,000。

页面顶部的**默认模型**用于新会话。保存第一个端点时会一并设置。

**辅助模型**用于生成会话标题等小任务。在你选择其他模型之前，它使用会话自己的模型；选择之后，该模型的端点会收到这些任务所需的文本。如果 `cordis.patch.yml` 为 [`auxiliary-model`](../../llm/auxiliary-model/README.zh.md) 行列出了候选模型，则显示**自动**。

**移除**会删除端点以及为它填写的密钥。如果密钥保存在并非由本页选定的名称下，则会保留，因为其他功能可能正在使用它。

<a id="name-the-first-run-page"></a>
### 指定首次运行提示打开的页面

注册了自己的 `settings.section` 页面的浏览器插件，可以调用 `ctx.provide('modelSetupPage', { section: '<其页面 id>' })`。此后提示中的按钮会打开该页面，而不会打开端点表单。页面名称在用户按下按钮时读取，因此与加载顺序无关，并随插件卸载而失效。没有指定页面时，提示打开上述表单。如果指定的 id 没有对应的已注册页面，也会打开该表单，并在浏览器控制台输出警告。只有一个插件可以指定页面，第二个插件会加载失败。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

宿主半侧是一个空的 `apply`，只为让本包占一条 Loader 行。浏览器半侧以 id `models` 注册进 `settings.section`，`ui-settings-models` 也使用该 id，因此一个组合只启用两者之一。它还注册 `settings.onboarding` 步骤 `model-endpoint`；已保存端点、已有可用模型、设置只读或读取失败时，该步骤直接完成，不显示任何内容。

端点是 `llm-pi-ai` 命名空间 `providers` 字典中的条目。页面逐字段写入，因此请求头、超时等未显示的字段在编辑后保持不变。默认模型是 `agent-default-model` 命名空间，辅助模型是 `auxiliary-model` 命名空间。选择辅助模型会清除其推理强度，因为新模型可能不提供该强度。

保存时依次写入密钥、端点和默认模型。填写的密钥最先写入，端点因此不会在缺少该密钥时变为可选。如果后面的步骤被拒绝，表单保持打开，再次保存会继续处理同一个端点。端点写入携带打开表单时的设置修订号，因此别处的更改会先报告，再被覆盖。

随应用提供的服务，其模型和复制的上限来自随 [`llm-pi-ai`](../../llm/llm-pi-ai/README.zh.md) 安装的目录，不发起网络请求。**获取模型**是页面上唯一会联系服务器的操作：联系的是表单中的地址，或 OpenRouter；后者的列表在两次发布之间会变化，因此实时读取。

新的 Chat Completions 端点在保存时带有 `compat.supportsStore: false`，除非其提供信息设置了其他开关；否则适配器会发送 OpenAI 的 `store` 字段，而严格的服务器会拒绝该字段。编辑时 `compat` 保持不变。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-settings-models](../ui-settings-models/README.zh.md)——本页取代的页面。
- [ui-settings](../ui-settings/README.zh.md)——设置外壳、其各分区，以及共享的设置镜像。
- [llm-pi-ai](../../llm/llm-pi-ai/README.zh.md)——为端点提供服务并列出其模型的适配器。

-----

<a id="model-experience"></a>
## 模型体验

无，本包是浏览器侧的设置界面，不注册任何模型面。

#### KV 缓存影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **需要密钥以外信息的服务**——Amazon Bedrock、Google Vertex AI 等提供方在 `cordis.patch.yml` 中配置，之后会出现在本页供编辑。
- **所有任务共用一个辅助模型**——单个任务的模型和辅助模型的推理强度在 `cordis.patch.yml` 中设置。
- **中英文文案**——其他界面语言显示英文。
- **固定的推理强度**——开关提供 low、medium 和 high；其他强度在 `cordis.patch.yml` 中配置，不改动开关时保持不变。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
