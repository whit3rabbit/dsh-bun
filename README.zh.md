<div align="center">

# <img src="whale-bun.svg" width="190" alt="dsh-bun"><br>DeepSeek Harness Bun 隐私版

*非官方社区移植版*

**[下载隐私版](https://github.com/whit3rabbit/dsh-bun/releases?q=privacy)** · [隐私变更](#privacy-branch) · [快速开始](#run) · [基准测试](#benchmarks) · [Docker](#docker) · [桌面应用](#desktop) · [开发说明](#run-from-source) · [许可证](#license)

使用 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 在工作区编写代码、运行命令和审查变更。<br>命令行、Web 界面和 Tauri 桌面应用均内含 Bun 运行时。

[English](README.md) | 中文

</div>

> **想使用 DeepSeek 登录、模型和搜索？** 请选用 [master 分支](https://github.com/whit3rabbit/dsh-bun/tree/master)和[标准发行版](https://github.com/whit3rabbit/dsh-bun/releases/latest)。如需隐私版默认设置，请选以 `-privacy` 结尾的标签。Latest 标记指向 master。

<a id="privacy-branch"></a>

## 隐私变更

隐私分支跟踪 `master`，并通过内嵌于可执行文件的附加 `cordis.privacy.patch.yml` 覆盖层移除默认外发请求。以下变更默认生效，并由 CI 中的 `bun run test:no-callouts` 在六个配置（`web`、`desktop`、`acp`、`sdk`、`sdk-preset`、`sdk-minimal`）上验证：

| 范围 | 禁用、移除或修改的内容 |
| --- | --- |
| 遥测与上传 | 禁用 `otel`、`session-telemetry-otel`、`desktop-product-telemetry`、`product-analytics`、`session-log-deepseek`、`plugin-package-inventory-deepseek`、`deepseek-llm-api-extensions` 和 `remote-config`。消息反馈仅保留在本地设备。 |
| DeepSeek 账户与默认模型 | 禁用 `deepseek-account`、`deepseek-auth`、`llm-deepseek`、`llm-deepseek-account`、`ui-settings-account`、`ui-account-notifications`、`deepseek-account-notifications`、`deepseek-chat-import`、`web-search-deepseek` 和 `web-deepseek-api`。清空 `agent-default-model`，并用厂商中立的**设置 > 模型**页面替换官方页面。 |
| 注册表、镜像与目录 | 禁用 `plugin-recommendations`、`upstream-skills`、`ui-plugin-manager` 注册表探测、npm 备用镜像（`registry.npmmirror.com`）和 npm 文件 CDN（`jsdelivr`、`unpkg`、`npmmirror`）。在默认目录中隐藏 17 个 DeepSeek 及中国区托管提供商（用户自行配置的仍会显示）。 |
| 可选插件包 | 将可选连接器、IM 集成、侧边栏浏览器及会发起外发请求的实验性插件包移至按需安装，并从打包产物中排除（仍可通过后续补丁层重新启用或手动安装）。 |
| 桌面页面策略（CSP） | 在 Tauri 桌面应用中，页面仅允许从自身和环回地址加载脚本、样式、图片、字体、框架和数据，防止模型回复中的远程图片泄露你的 IP 或通过提示词注入外传内容。详见[桌面应用](PRIVACY.md#desktop-app)。 |
| 请求头与身份标识 | 移除 `x-deepseek-harness-user-id`、`-session-id`、`-compact` 及 OpenRouter 归属头；外发 `User-Agent` 设为 `agent-client/1.0`，MCP OAuth 以 `Agent Client` 注册，默认系统提示词使用中立表述。 |
| 网页搜索 | 用免密钥的 DuckDuckGo 及五个轮换备用服务（Parallel、Exa、Firecrawl、Keenable、Tavily）替代 DeepSeek 搜索。可在 `web-search-keyless` 上设置 `fallbacks: []` 以仅使用 DuckDuckGo，或设置 `searxngBaseURL` 以使用自己的 SearXNG 服务器。 |

**主动使用功能时仍会访问网络的部分：**提示词会发送给你配置的模型提供商，网页搜索会将查询发往 DuckDuckGo 或其[备用服务](PRIVACY.md#web-search)，网页抓取会访问指定网址（在普通浏览器中运行 `dsh web` 时，回复中的远程图片仍会加载）。完整的插件和文件变更清单见 [PRIVACY.md](PRIVACY.md)。

<a id="run"></a>

## 快速开始

在 **Assets** 中选择对应系统的文件。将文件重命名为 `dsh-bun`（Windows 上保留 `.exe`），在下载目录运行。若缺少所需文件，请查看同一版本系列的较早发行版。

| 系统 | 下载文件 | 启动 Web 界面 |
| --- | --- | --- |
| Windows x64 | `dsh-bun-x86_64-pc-windows-msvc.exe` | `.\dsh-bun.exe web` |
| macOS, Apple silicon | `dsh-bun-aarch64-apple-darwin` | `chmod +x dsh-bun && ./dsh-bun web` |
| macOS, Intel | `dsh-bun-x86_64-apple-darwin` | `chmod +x dsh-bun && ./dsh-bun web` |
| Linux x64 | `dsh-bun-x86_64-unknown-linux-gnu` | `chmod +x dsh-bun && ./dsh-bun web` |

**按所需功能选择。** 上面的单个可执行文件上手最快，但缺少部分原生模块：

| 功能 | 单个可执行文件 | [桌面应用](#desktop) | [Docker](#docker) 或运行时压缩包 |
| --- | --- | --- | --- |
| 终端和图片附件 | 不支持 | 支持 | 支持 |
| Word 和 PowerPoint 预览 | 不支持 | 支持 | 不支持 |
| 在 Windows 和 macOS 上以沙箱运行命令 | 支持 | 支持 | 使用压缩包时支持 |
| 在 Linux 上以沙箱运行命令 | 仅在已安装 `bwrap` 时支持 | 需要 `bwrap` 或 Landlock | 需要 Landlock；压缩包也可使用 `bwrap` |

DSH 会拒绝无法放入沙箱的命令。使用压缩包时，解压与系统对应的 `dsh-runtime-<target>.tar.gz`，将 `dsh`、`rg` 和 `node_modules` 保留在同一目录，运行 `./dsh web`（Windows 上为 `.\dsh.exe web`）。

> **正在使用旧版 Windows `.exe`？请更新。** 在 `v0.3.0-rc.5-bun1.5.0-r2-privacy` 之前，即使选择了沙箱，单个可执行文件也会在没有沙箱的情况下运行命令。

Windows 版 `.exe` 内含沙箱所需的 `koffi` 库，运行时会将其解压到临时文件夹。如果安全软件拦截该文件，以沙箱运行的命令会被拒绝。请允许该文件，将 `BUN_TMPDIR` 设为工作区之外的可用文件夹，或改用桌面应用。

打开终端显示的网址，在**设置 > 模型**中添加提供商并选择模型，然后[打开工作区](docs/user/guide/index.zh.md)。

运行预览版前请阅读[安全说明](SAFETY.zh.md)。命令和插件可以访问你的文件和凭据。请保护 `~/.dsh`（Windows 上为 `%USERPROFILE%\.dsh`）中的密钥和会话。

<a id="benchmarks"></a>

## 基准测试

### macOS 27.2.1 · DSH 0.4.0-rc.1 · Bun 1.5.0

测试日期为 2026-12-28，使用配备 36 GB 内存的 M4 Max。两个 Bun 可执行文件均在本地由标签对应的提交构建。

| 构建 | 版本 | 提交 |
| --- | --- | --- |
| master | `v0.4.0-rc.1-bun1.5.0-r6` | [`2b7f45e67d`](https://github.com/whit3rabbit/dsh-bun/commit/2b7f45e67d) |
| privacy | `v0.4.0-rc.1-bun1.5.0-r6-privacy` | [`6d95136734`](https://github.com/whit3rabbit/dsh-bun/commit/6d95136734) |
| 上游 | npm 上的 `@deepseek-ai/dsh@0.4.0-rc.1` | 未记录 |

| 指标 | 上游 · Node.js 26.15.1 | master · Bun 1.5.0 | privacy · Bun 1.5.0 |
| --- | ---: | ---: | ---: |
| CLI `--help` | 73–82 ms | 26 ms | 27 ms |
| 首次 HTTP 200 | 1,475 ms | 728 ms | 636 ms |
| 每秒请求数 | 2,450 | 4,070 | 4,080 |
| 延迟，p95 / p99 | 169 / 401 ms | 48 / 48 ms | 47 / 48 ms |
| 启动 5 秒后的空闲 RSS | 234 MiB | 309 MiB | 300 MiB |
| npm 安装目录或 Bun 可执行文件 | 632.18 MiB | 227.85 MiB | 242.67 MiB |

两个 Bun 版本启动更快、吞吐量更高，但内存占用高于上游。数值为 10 次服务器启动的中位数，每次启动后通过 100 个连接发送 1,000 个请求，没有请求掉线。较早的 Bun 版本（DSH 0.3.0-rc.4，尚未嵌入 Web 界面）在这台 Mac 上首次返回 HTTP 200 耗时 340 ms。

### Windows 11 · DSH 0.3.0-rc.5 · Bun 1.5.0

在同一台配备 Core i9-14900F 和 64 GB 内存的电脑上，首次通过身份验证的响应耗时从上游的 **2,490 ms** 降至 **master 的 590 ms** 和 **privacy 的 545 ms**。测试覆盖本地服务器和 CLI（命令行界面），不含模型推理。

![与上游相比，master 和 privacy 的 CLI 启动耗时分别减少 71% 和 69%，首次 HTTP 200 响应耗时分别减少 76% 和 78%，吞吐量分别增加 18% 和 26%。](docs/assets/bun-windows.zh.svg)

每个版本测试两轮，共启动 CLI 22 次、服务器 10 次。每次启动服务器后通过 100 个连接发送 1,000 个请求。三个版本各自完成全部 10,000 个请求。下表数值经过四舍五入。

| 指标 | 上游 · Node.js 26.13.0 | master · Bun 1.5.0 | privacy · Bun 1.5.0 |
| --- | ---: | ---: | ---: |
| CLI `--help` | 120 ms | 35 ms | 37 ms |
| 首次 HTTP 200 | 2,490 ms | 590 ms | 545 ms |
| 每秒请求数 | 1,690 | 2,000 | 2,130 |
| 延迟，p95 / p99 | 84 / 88 ms | 87 / 88 ms | 83 / 84 ms |
| 启动 5 秒后的工作集 | 259 MiB | 26 MiB | 25 MiB |
| npm 安装目录或 Bun 可执行文件 | 644.68 MiB | 246.47 MiB | 246.70 MiB |

**启动耗时改善最明显。** 尾部延迟变化很小。Windows 在 Bun 启动后裁剪工作集，因此读数差异会夸大内存节省量。大小统计涵盖上游整个 `node_modules` 目录，而 Bun 仅统计可执行文件，不含外置原生模块。

<details>
<summary>测试条件、内存采样和早期 Windows 结果</summary>

[Bun 脚本](scripts/benchmark.ts)和[上游脚本](scripts/benchmark-upstream.ts)从新进程启动开始计时，包括令牌验证和首次成功加载页面。Windows 对照组使用 `@deepseek-ai/dsh@0.3.0-rc.5`。隐私版启动的服务也更少，因此差异反映整个发行版的表现。

| Windows 工作集 | 1 秒 | 2 秒 | 3 秒 | 4 秒 | 5 秒 |
| --- | ---: | ---: | ---: | ---: | ---: |
| master (MiB) | 222.7 | 2.2 | 21.3 | 22.0 | 26.1 |
| privacy (MiB) | 211.4 | 1.9 | 20.0 | 20.7 | 25.3 |

执行 `Bun.gc(true)` 后，Windows 主机调用 `SetProcessWorkingSetSize` 移出驻留页。相关内存仍可能在使用。上游没有这一步。

在 macOS 上，10 次服务器启动耗时分别为：master 647 至 901 ms，privacy 610 至 725 ms，上游 915 至 1,612 ms。Bun 每次启动均使用空的 DSH 主目录；上游在每轮测试内重复使用同一主目录。每个 Bun 版本运行 `--help` 30 次；上游分两轮运行，每轮 11 次，因此表中列出两轮各自的中位数。在早期测试中，并发连接数达到 256 时部分突发请求掉线，160 或以下未观察到掉线。

早期 Windows x64 测试使用 DSH 0.2.1-alpha.4 源码和 Bun 1.3.5，未记录上游版本。硬件和负载设置也有所不同。请仅在表内比较。桌面大小仅统计外壳。

| 早期 Windows 测试 | 上游 | Bun 1.3.5 |
| --- | ---: | ---: |
| npm 安装目录或可执行文件 | 460.74 MB | 120.36 MB |
| 桌面外壳 | Electron ≥230 MB | Tauri 3.91 MB |
| CLI `--help` | 130–250 ms | 400 ms |
| HTTP 200 | 1,800–2,500 ms | 1,800–2,100 ms |
| 工作集 | 180–320 MB | 22–29 MB |
| 每秒请求数 | 250–400 | 1,411–1,572 |
| p95 / p99 | 1,200–2,000 / ≥2,500 ms | 583 / 626 ms |

</details>

<a id="docker"></a>

## Docker

请先在 [Docker Hub](https://hub.docker.com/r/followthewhit3rabbit/dsh-bun/tags) 确认是否有 `privacy` 标签。若尚未发布，请按下方说明在本地构建。`latest` 镜像启用 DeepSeek 服务。请在允许容器修改的项目目录中运行。

```sh
docker run -it --rm --name dsh-privacy -p 127.0.0.1:3080:3080 \
  -v dsh-privacy-home:/home/dsh -v "$PWD:/workspace" \
  followthewhit3rabbit/dsh-bun:privacy
```

打开终端中显示的登录网址并妥善保管。每次重启后网址都会变化。命名卷会保留会话、设置和凭据。两个版本应使用不同的卷。

**在 Mac 上，Docker Desktop 需要[另外两个选项](docker/#on-a-mac)**，否则代理的 shell 命令无法访问你的项目。

| 版本 | Web 界面 | 含 Chromium 和 Playwright |
| --- | --- | --- |
| 标准版 | `:latest` | `:latest-browser` |
| 隐私版 | `:privacy` | `:privacy-browser` |

<details>
<summary>标签不可用时在本地构建隐私版镜像</summary>

请安装 Bun，使用新检出的 `privacy` 分支。ARM64 使用 `aarch64`，x64 请将其替换为 `x86_64`。

```sh
bun install --frozen-lockfile
bun run build:linux-runtime
mkdir -p dist/privacy-bundle
tar -xzf dist/linux-runtime/dsh-runtime-aarch64-unknown-linux-gnu.tar.gz -C dist/privacy-bundle
docker build --build-context bundle=dist/privacy-bundle --target slim -t dsh-bun:privacy-local docker
```

返回项目目录。将上方运行命令中的 `followthewhit3rabbit/dsh-bun:privacy` 替换为 `dsh-bun:privacy-local`。

</details>

镜像支持 Linux x64 和 ARM64。执行 shell 命令需要主机支持 Landlock。Chromium 运行时未启用自身的沙箱。版本固定、权限和远程访问详见 [Docker 指南](docker/)。

<a id="desktop"></a>

## 桌面应用

Tauri v2 在原生窗口中打开 Web 界面，并管理本地 Bun 服务器。安装包包含引擎和原生模块。外部链接在默认浏览器中打开。

| 系统 | [发行页面](https://github.com/whit3rabbit/dsh-bun/releases?q=privacy)中的安装包 |
| --- | --- |
| macOS | `_aarch64.dmg`（Apple 芯片）或 `_x64.dmg`（Intel） |
| Windows x64 | `_x64-setup.exe` 或 `.msi` |
| Linux x64 | `.AppImage`、`.deb` 或 `.rpm` |

macOS 和 Windows 可能会提示安装包未签名。打开前请确认发行来源和版本。

其他产品可以将此窗口与自己的引擎和设置一起使用。每个发行版都单独提供该窗口，文件名为 `dsh-desktop-<target>`。使用 `--launch <file> [arguments...]` 启动它，或将该文件放入 macOS 应用，路径为 `Contents/Resources/launch.json`：

```json
{ "command": ["/path/to/program", "argument"], "env": { "PATH": "/usr/bin:/bin" }, "title": "My product" }
```

窗口会依次附加这些参数和 `--no-open --port <number>`，在当前目录中运行该程序，并打开其输出中 `dsh web: ` 之后的地址。端口号由标题决定，使页面能保留其存储的数据；该端口被占用时为 0。只有 `command` 是必填项。标准输入关闭时，该程序必须结束。

<a id="run-from-source"></a>

<details>
<summary><strong>开发说明 · 源码构建、Bun 适配与检查</strong></summary>

### 从源码构建

请安装 [Bun](https://bun.sh) (>= 1.5.0)。构建桌面应用还需安装 [Rust](https://rustup.rs) 和 [Tauri 所需依赖](https://v2.tauri.app/start/prerequisites/)。

```sh
git clone --branch privacy https://github.com/whit3rabbit/dsh-bun.git
cd dsh-bun
bun install --frozen-lockfile
bun run build:binary
./dist/dsh-bun web
```

请保留 `dist/` 的完整内容。首次构建后可用 `bun apps/cli/src/bin.ts web` 从源码启动主机。开发桌面应用时，先执行 `bun run build:sidecar`，再进入 `apps/desktop/src-tauri` 执行 `cargo run`。

### Bun 移植实现

移植版保留 [Cordis 内核和插件接口](docs/architecture.zh.md)。[BUN.md](BUN.md) 列出所用的 Bun 功能、尝试过的选项及其测量结果。

| 范围 | 实现 |
| --- | --- |
| 工作区 | 分支构建用 Bun 工作区和 `bun.lock` 取代 pnpm。包导出将 Bun 指向 TypeScript 源码。 |
| 工作线程与加载 | PTC 运行时用 `Bun.Transpiler` 处理 TypeScript。启动时会跳过 Bun 虚拟路径上的 Node 加载钩子。热重载通过 `require.cache` 替换插件；在 Bun 上，它也包含 ES 模块。 |
| [Web 服务器](packages/host/webserver/src/index.ts) | Bun 运行上游服务器，该服务器通过 `node:http` 监听，因此插件、RPC 网关、终端和热重载的接口保持不变。服务器附带一个 Elysia 实例，但本仓库中没有软件包向其添加路由。 |
| [编译后的 CLI](scripts/compile-binary.ts) | CLI 和桌面辅助进程使用 ESM 字节码，内嵌 Web 界面、内置插件和 TypeRT 清单。默认不自动加载本地 `bunfig.toml` 和 `.env*`。 |
| RPC | 网关可解析 JavaScriptCore 的方法签名。构建可执行文件时禁止添加 `--minify`，因为 RPC 绑定需要读取函数源码中的参数名。 |
| [插件安装](packages/boot/plugin-manager) | `BUN_BE_BUN=1` 让可执行文件运行 Bun 包管理器。`--trim` 和 `--aot` 均会移除该功能。用 `--registry` 选择注册表。 |
| [原生模块](scripts/package-native-system.ts) | 打包时将终端、图片和文件锁依赖放在可执行文件旁。Windows 用 `bun:ffi` 调用系统接口。Linux 附带 Landlock 启动器。 |
| [桌面应用](scripts/build-sidecar.ts) | Tauri v2 取代 Electron。构建时按目标架构选择辅助进程和 ripgrep。 |
| [隐私版](PRIVACY.md) | Cordis 覆盖配置关闭 DeepSeek 服务。编译后的主机内嵌基础和 Web 覆盖配置。打包时排除可选网络集成。 |

### 检查和基准测试

| 命令 | 范围 |
| --- | --- |
| `bun run lint` | 先生成 TypeRT 源码，再运行 `bun lint --no-script`。可用 `bun run lint:fix` 应用修复。 |
| `bun run check:types` | 对主机和客户端源码运行 `bun check`。诊断数量超过各文件基线时检查失败。 |
| `bun run test:boot` | 启动 Cordis 和 Web 服务器，然后测试登录令牌和验证后的页面。 |
| `bun run test:plugins` | 更新[插件兼容性报告](https://github.com/whit3rabbit/dsh-bun/blob/privacy/docs/PLUGIN_COMPATIBILITY.md)。 |
| `bun run test:enabled-plugins` | 如果某个配置启用了未经审核的插件，或已启用的插件引用了未经审核的 DeepSeek 或中国托管服务，则检查失败。无需构建。 |
| `bun run test:no-callouts` | 构建后观察六个配置（含桌面端），每个观察 12 秒，并用模拟模型回答一条消息。检查只能看到经记录代理发送的请求，并验证桌面端页面策略。 |
| `bun run benchmark` | 在 `build:binary` 后测量本地构建。 |

复现 Windows 对比时，请使用 DSH 0.3.0-rc.5、Bun 1.5.0 和 Node.js 26.13.0。在仓库根目录运行以下命令。每个基准测试运行两次，同时记录 DSH 版本和运行时版本。

```sh
npm install --prefix ../upstream-dsh @deepseek-ai/dsh@0.3.0-rc.5
bun run benchmark:upstream
```

[CI](.github/workflows/ci.yml) 构建一次客户端和 Web 界面，随后由 `build:binary:prebuilt` 复用。[同步工作流](.github/workflows/upstream-sync.yml) 检查上游发行版并发起从 master 到 privacy 的合并请求。

编译后的可执行文件可以运行 PTC 程序。

</details>

## 对 Oh My BunDSH 的支持

[Oh My BunDSH](https://github.com/whit3rabbit/oh-my-bundsh) 是一个独立项目，以本移植版的隐私版作为引擎，并加入自己的启动器和插件。它的代码保留在该项目中。本仓库提供它所需的通用接口，其他产品和插件也可以使用：

| 范围 | 新增内容 | Oh My BunDSH 的用途 |
| --- | --- | --- |
| [桌面窗口](#desktop) | `--launch` 可在窗口中启动其他程序，每个发行版都单独提供该窗口（[#101](https://github.com/whit3rabbit/dsh-bun/pull/101)）。页面对话框、页面存储的数据、隐藏的窗口和拖放的文件均可正常工作（[#104](https://github.com/whit3rabbit/dsh-bun/pull/104)）。 | `bundsh desktop` 和 Mac 应用 |
| [上下文用量指示](packages/client/ui-conversation/README.zh.md) | 插件可通过 slot `conversation.composer.meter` 替换消息框下方的圆环（[#109](https://github.com/whit3rabbit/dsh-bun/pull/109)）。 | 它的上下文用量表 |
| [终端输入](packages/api/terminal-controller/README.zh.md) | `writeBinary()` 向本地和 SSH 终端发送原始字节，用于鼠标报告（[#133](https://github.com/whit3rabbit/dsh-bun/pull/133)）。 | 它的 Ghostty 终端，尚未包含在发行版中 |
| [轮次的文件内容](packages/deliverables/workspace-changes/README.zh.md) | `ctx.workspaceChanges.contents()` 返回已更改文件在轮次前后的准确内容（[#131](https://github.com/whit3rabbit/dsh-bun/pull/131)）。 | `/undo` 和 `/redo` |
| [GitHub 和 GitLab](docs/subsystems/forge.zh.md) | 提供方可以创建变更请求并读取检查失败的原因，应用可以使用自己的设置页面（[#137](https://github.com/whit3rabbit/dsh-bun/pull/137)）。隐私版构建包含这些插件，但不启用（[#139](https://github.com/whit3rabbit/dsh-bun/pull/139)）。 | 它的 GitHub、GitLab 和 Gitea 插件 |
| [语言服务器](packages/lsp/lsp/README.zh.md) | `ctx.lsp` 报告诊断信息、提出重命名方案并接收文件更改（[#45](https://github.com/whit3rabbit/dsh-bun/pull/45)）。 | 它的 `lsp` 插件，其中带有这些软件包的副本 |
| [沙箱](packages/sandbox/sandbox/README.zh.md) | 策略可以阻止网络访问和对指定路径的读取，适用于 macOS 和使用 `bwrap` 的 Linux（[#78](https://github.com/whit3rabbit/dsh-bun/pull/78)）。 | 限制语言服务器 |
| [工具 schema](packages/llm/llm-pi-ai/README.zh.md#tool-parameters) | 插件可通过 `llm-pi-ai/tool-parameters` 让每个工具的 schema 适应端点（[#52](https://github.com/whit3rabbit/dsh-bun/pull/52)）。 | 它的 `schema-compat` 插件 |
| [模型提供方](https://github.com/whit3rabbit/dsh-bun/blob/privacy/packages/llm/llm-pi-ai/README.md)，仅限隐私版 | 插件可用 `ctx.piAiProviders.offer()` 在模型页面列出提供方（[#42](https://github.com/whit3rabbit/dsh-bun/pull/42)），`keyless` 不向无需密钥的服务器发送密钥（[#89](https://github.com/whit3rabbit/dsh-bun/pull/89)）。 | 它的提供方列表和免费模型 |

它还依赖本移植版所有用户都能使用的部分：[`dsh-runtime` 归档](#run)、[Docker 镜像](#docker)、[agent 浏览器](packages/experimental/browser-cdp/README.zh.md)和 [Computer Use](packages/computer-use/cua/README.zh.md) 附加组件，以及默认忽略项目 `.env` 文件的规则，除非设置 `DSH_PROJECT_ENV=1`（[#76](https://github.com/whit3rabbit/dsh-bun/pull/76)）。

<a id="license"></a>

## 许可证

[MIT](LICENSE)。DeepSeek AI 创建了 DeepSeek Harness。[EVIN 和贡献者](https://github.com/evinelias/dsh-bun) 开发了最初的 Bun 移植版。
