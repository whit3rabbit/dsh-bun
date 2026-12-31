---
description: "供 Host 包在打开内容不受信任的仓库时启动程序使用的程序查找：忽略该仓库可以填充的 PATH 条目。"
kind: "package-library"
---

# @deepseek-ai/dsh-trusted-path

[English](README.md) | 中文

## 概述

`dsh-trusted-path` 在 `PATH` 上查找程序，并忽略已打开仓库的内容可以填充的条目。Host 在沙箱之外按名称启动程序之前，请使用它。否则，`PATH` 中的 `.` 或仓库内的文件夹会让该仓库提供该程序，包括沙箱 runner 本身。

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

请列出内容不受信任的每个目录：Host 的启动目录、工作区，以及受限命令可以写入的其他根目录。

```ts
import { trustedExecutable, trustedPathEnvironment } from '@deepseek-ai/dsh-trusted-path'

const untrusted = [process.cwd(), '/home/me/project']
const bwrap = trustedExecutable('bwrap', untrusted) // '/usr/bin/bwrap', or undefined
const env = trustedPathEnvironment(process.env, untrusted) // for a child such as git, which looks up its helpers
```

请用 `trustedExecutable` 返回的路径启动程序。裸名称会在启动时再次查找，此时相对条目会从子进程的工作目录中选择程序。对于必须由系统提供的程序，请将 `homeDirectories()` 作为 `writable` 传入，使主目录绝不会提供它；`trustedPathEnvironment` 接受同样的参数。对于还会启动其他程序的子进程，请传入 `trustedPathEnvironment`。拥有 `ctx.subprocess` 服务的代码请改为调用 [`trustedExecutable()` 与 `trustedPathEnv()`](../../subprocess/subprocess/README.zh.md)，它们也覆盖远端执行。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

相对条目会被丢弃；位于所列目录、包含该目录的仓库或其任一上级目录的 `node_modules` 之内的条目也会被丢弃，比较时同时使用原始写法与解析符号链接后的路径。包含主目录的目录只排除其 `node_modules`，因为那样也会排除用户安装在主目录中的程序。作为 `writable` 传入的目录可由受限命令写入，因此没有这一例外，因为该命令可能已在其中放置程序。此时文件系统根目录只排除主目录；如果它本身就是主目录，则不排除任何条目，否则将没有任何已安装的程序可用。`trustedExecutable` 还会跳过指向被排除目录中程序的链接；调用方自行查找时可用 `isTrustedProgram` 进行同样的检查。含有链接的条目会留在 PATH 中，因为它可能包含其他程序，因此自行查找程序的子进程仍可能找到该链接。没有剩余条目时，`PATH` 指向空设备，因为 POSIX 查找会把空 `PATH` 视为当前目录。这些函数是同步的，因此调用方可以在不让出执行权的情况下查找并启动程序。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | PATH 过滤、环境副本与程序查找 |
| [`tests/trusted-path.spec.ts`](tests/trusted-path.spec.ts) | 相对条目、内含条目、符号链接与主目录用例 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [工具包地图](../README.zh.md) — 其他共享原语。

-----

<a id="model-experience"></a>
## 模型体验

无，因为此程序查找不注册任何面向模型的内容。

#### KV Cache 影响

此处没有内容进入模型请求，因此不影响提供方缓存复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **只有所列目录不受信任** — 位于调用方未列出的工作区内，或位于不受信任代码可写的其他目录内的绝对条目会被保留。
- **不记录之前的命令** — 命令写入主目录的程序，在调用方不再把该目录列为 `writable` 之后，会重新被视为已安装。
- **仅支持 POSIX 查找** — `trustedExecutable` 不尝试 Windows 可执行文件扩展名。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

无。

</details>
