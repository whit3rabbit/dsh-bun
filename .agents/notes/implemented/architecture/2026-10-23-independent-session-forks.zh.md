# Agent Note: 普通 fork 记录来源，但不是其子会话

Status: implemented

[English](2026-10-23-independent-session-forks.md) | 中文

## 问题

同时用 `parentSession` 表示复制历史和委派，会让普通 fork 看起来像子代理。消费方可能发送错误的子代理启动通知、隐藏可恢复会话，或施加相对来源的排序。仅删除写入仍会误分类历史普通 fork，并暴露 V4 reader 的一项假设：继承投递确认要求父 ID，尽管已验证的 seed 区间已经标识复制事件。

## 决策

普通 fork 保留完整的选定前缀、`isSeeded`、`inheritedEventCount` 及继承结束标记，并自 2026-12-28 起将来源记录为 `parentSession`，不带 `origin`。侧边栏需要它才能将 fork 显示在其来源 Session 之下。来源仅说明出处：凡依据创建者行事的 reader 都先检查 `origin`，不得仅凭 `parentSession` 认定归属或权限。子代理保留直接创建者，包括 backend 复制历史的情况。`origin: subagent` 提供粗粒度分类，`origin: side` 标记作为侧栏对话创建的普通 fork，遵循[侧栏对话规则](../../../../packages/experimental/client-ui-sidechat/README.zh.md)；有效的自身区间 descriptor 单独提供继续运行身份。历史父元数据保持可读且不变。运行时 Agent 归属仍遵循[运行时身份规则](../../../../docs/subsystems/core.zh.md)。

V4 reader 仅在已验证的继承区间中允许其他 Session 的投递 ID。自身区间标记仍要求当前 ID，每个活动代际的 `throughSeq` 必须早于其标记。这些检查不使用已记录的来源，因为 2026-10-23 至 2026-12-28 之间写入的 fork 没有来源。

## 兼容性

这是没有声明持久化类型变化的同版本行为变更。生成清单报告没有 schema 转换，因此不需要新增类型确认或定稿检查点。已有普通 fork 和子代理日志保留其含义，新 reader 接受有父关系及无父关系的 seed，且不改写任一种。冻结 schema 与历史代际保持不变。

已发布的 `dsh-v0.2.0-rc.2` 校验器与所审查 master 基线具有相同的依赖父关系的投递检查。修改此检查之前，真实的普通及压缩 JSONL 探针验证：无父关系的普通和嵌套 fork 在 read、write 打开时都被拒绝，之后文件字节完全一致。拒绝发生在完整日志的关系校验期间，早于授予句柄或尾部修复。旧 reader 报告损坏而非升级诊断；[升级指南](../../../../docs/upgrade-guide/v0.2.1-rc.3/independent-session-forks/guide.zh.md)明确说明这一诊断限制。没有活动继承投递标记的无父关系 seed 仍然可读。这一已观察到的接纳行为满足[安全拒绝规则](../process/2026-10-08-session-reader-compatibility-review.zh.md)；可选字段本身不是依据。

## 考虑过的替代方案

**不记录来源。** 此方案最先发布，使所有 fork 在列表中平铺。存在多个 fork 时，用户无法看出各自来自哪个对话；仅在客户端记录则会随浏览器存储一起丢失。

**用其他字段保留来源。** `forkSourceId` 等替代字段需要每个 reader 支持新的 header 字段，而侧边对话和回退子会话已经以相同含义使用 `parentSession`。

**清除已有日志的父元数据。** 修改历史会丢失已记录信息，并违反代际不可变保证。消费方可以在不清理的情况下区分旧普通 fork。

**仅因旧 reader 拒绝部分新日志就升级格式。** 现有继承区间和完整日志检查阻止不安全执行与截断。全局升级和相邻复制不会为这次转换增加保护；同版本拒绝的诊断限制已有明确记录。

## 影响

在这两个日期之间写入的 fork 没有来源，保留在列表顶层，不作猜测。筛选无父会话的搜索不再返回新 fork。手动排序保留已保存位置；嵌套 fork 跟随其来源，并在同级中保持自己的位置。操作期间访问来源保留标题递增和工作区选择。[侧会话提案](../../rejected/feature/2026-07-08-interactive-side-sessions.zh.md)保留独立的交回设想。运行时归属、投影缓存身份和 Team 成员关系决策仍分别有用，未被取代。

验证覆盖普通、嵌套、历史及子代理 seed 的真实 fork／持久化／重新打开路径，自身区间外来投递及非法坐标的无写入拒绝，SDK 通知分类、ACP 恢复、客户端排序与标题生成。TypeScript 和 Python 录制 SDK 场景创建普通及嵌套 fork 和携带历史父元数据的会话，同时保留真正子代理的预期生命周期。
