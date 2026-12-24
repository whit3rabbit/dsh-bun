---
description: "插件页中的插件安装源页面：安装插件所用的 npm 源或镜像。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-plugin-registry

[English](README.md) | 中文

## 概述

打开**插件 → 插件安装源**，即可从你自己的 npm 源或镜像（而非公共源）安装插件。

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

在**默认 npm 源**中填写地址，例如 `http://localhost:4873/`，然后保存。下一次安装即使用该地址，应用内和 `dsh plugin` 均生效，无需重启。该源失败或没有某个包时，不会改为询问公共源，除非 [plugin-manager](../../boot/plugin-manager/README.zh.md) 的 `fallbackRegistries` 列出了公共源。**恢复默认**或清空输入框，会恢复为运行本应用的机器上为 npm 配置的源。

地址必须以 `http://` 或 `https://` 开头，且不含用户名、密码、查询参数或片段。需要登录的源从那台机器的 `~/.npmrc` 读取令牌。

如需只重定向 `@deepseek-ai` 的包，请改为在该 `~/.npmrc` 中添加 `@deepseek-ai:registry=https://npm.example.com/`；作用域规则优先于本页设置。

自建源要么能从 npmjs 获取缺失的包（Verdaccio 默认如此），要么必须包含你安装的插件及其依赖，以及每个 profile 都依赖的 `@deepseek-ai/schemastery`、`@deepseek-ai/cosmokit` 和 `@standard-schema/spec`。官方附加组件按正在运行的 DSH 的确切版本请求。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

宿主半侧是一个空的 `apply`，只为让本包占一条 Loader 行。浏览器半侧在宿主提供 `plugin-manager` 命名空间期间注册进 `plugins.item`。表单写入该命名空间的 `registry` 字段，不改动其他字段。页面不联系任何服务器。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [plugin-manager](../../boot/plugin-manager/README.zh.md)——拥有该设置并决定各源询问顺序的服务。
- [ui-plugin-manager](../ui-plugin-manager/README.zh.md)——插件页及其安装对话框。

-----

<a id="model-experience"></a>
## 模型体验

无，本包是浏览器侧的设置界面，不注册任何模型面。

#### KV 缓存影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **保存时不测试地址**——错误的地址由下一次安装报告。
- **所有包共用一个地址**——单个包作用域的源在 `.npmrc` 中设置。
- **中英文文案**——其他界面语言显示英文。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
