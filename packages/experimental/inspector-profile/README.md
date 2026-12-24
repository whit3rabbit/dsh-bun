---
description: "Optional Web profile layer for raw Session logs, Chat node inspection, and the live Slot tree."
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-inspector-profile

English | [中文](README.zh.md)

## Summary

Enable this optional bundle to inspect Session data in the Sidebar, open NodeJS inspector and the Slot inspector tab in the bottom panel, and add the Statistics conversation tab. Host requests are recorded only after you turn that on. The bundle itself is off by default in Plugin Manager.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Open **Plugins**, select **More** beside **Experimental plugins**, and enable **Developer tools**; once on, it also appears on the main list. This selects `@deepseek-ai/dsh-experimental-inspector-profile` for the current Web profile.

The **Statistics** tab beside Chat and Trajectory shows per-turn and per-step context, timing, cache, and tool cost; see the [performance view package](../client-ui-stats/README.md). Open **Session log** from the Sidebar's new-tab menu or guide. [Session Inspector](../session-inspector/README.md) provides one view with selectable Raw log and Chat group presentations; Raw log is selected initially.

Press **Ctrl/Cmd+Shift+.** to open or collapse **NodeJS inspector** in the bottom panel with the packaged DevTools frontend. The panel's tab strip hosts its built-in NodeJS inspector tab first and any Developer tools tabs that other plugins contribute to the Inspector's `devtools.bottom.tab` slot. Enabling this bundle starts the local debugging backend; no user override or debugging argument is required. To fill the Network panel, open the inspector component under **Components** and turn on **Record Host fetch requests**. Recorded requests are not redacted and include credentials.

Click **Slots** beside the panel title to inspect the live Slot and Factory declaration tree without the DevTools frontend. Hover or select tree rows to preview or outline their page occurrences, use inspect mode to pick a declaration from the page, and read its declaration, occupants, and rendered DOM occurrences in the Properties pane. The bounds button maps every rendered Slot, and the tree/Properties split is resizable. See the [Slot inspector package](../client-ui-slot-inspector/README.md).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`cordis.patch.yml`](cordis.patch.yml) enables Session Inspector, the Slot inspector tab, the Statistics conversation view, and the NodeJS inspector backend with `captureFetch: true`, independently of debugging flags. [`cordis.bun.patch.yml`](cordis.bun.patch.yml) then sets `captureFetch: false`, so that enabling the bundle records no request. See the Inspector [README](../inspector/README.md) for debugging and capture behavior. Each plugin owns its behavior and lifetime.

</details>

-----

<a id="model-experience"></a>
## Model Experience

None, as this bundle mounts developer inspection plugins without contributing model context.

#### KV Cache effect

None; the bundle adds no request content.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Fewer DevTools features on Bun** — stall capture, CPU profiles, and heap snapshots of the Host need V8; see the [Inspector limitations](../inspector/README.md#known-limitations-and-deferred-work).
- **Web only** — the inspection views require the Web application's Session services.
- **Internal diagnostics** — the component switch remains available, but there is no dedicated Web debugging button. Enabling the bundle permits local code execution, and turning on request recording keeps credentials in memory; see the [security restrictions](../inspector/README.md#security).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
