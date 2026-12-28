---
description: "供 Host 包使用的 IP 地址分类器，防止不可信输入访问回环、私有或其他非公网地址。"
kind: "package-library"
---

# @deepseek-ai/dsh-public-address

[English](README.md) | 中文

## 概述

`dsh-public-address` 告诉调用方某个 IP 地址是否位于公网。当请求目标来自网页、消息或模型时，请在发出请求前使用它，使这些输入无法访问本机或其网络。名称解析、例外规则和拒绝消息由调用方负责。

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

传入已解析的地址，不要传入主机名：

```ts
import { isPublicAddress } from '@deepseek-ai/dsh-public-address'

console.log(isPublicAddress('93.184.216.34')) // true
console.log(isPublicAddress('::ffff:127.0.0.1')) // false
console.log(isPublicAddress('example.com')) // false: not an address
```

请检查名称解析出的每个地址，并连接到其中一个已检查的地址。再次解析可能返回不同的地址。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

被拒绝的范围包括回环、私有、链路本地、运营商级 NAT、多播和保留地址。携带 IPv4 地址的 IPv6 地址还会按该 IPv4 地址判断。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 地址范围和分类器 |
| [`tests/public-address.spec.ts`](tests/public-address.spec.ts) | 公网、本地和内嵌 IPv4 用例 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [工具包地图](../README.zh.md) — 其他共享原语。

-----

<a id="model-experience"></a>
## 模型体验

无，因为此地址分类器不注册任何面向模型的内容。

#### KV Cache 影响

此处没有内容进入模型请求，因此不影响提供方缓存复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **不解析名称** — 如果检查名称后由其他组件再次解析，该检查无法防止 DNS 重绑定。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

无。

</details>
