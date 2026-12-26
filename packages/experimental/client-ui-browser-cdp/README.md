---
description: "Ask in the conversation before the agent opens a new site in the built-in browser."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-browser-cdp

English | [中文](README.zh.md)

## Summary

This Client plugin shows the site requests of the [built-in browser](../browser-cdp/README.md) on the shared approval card above the prompt. The card names the site, says when its address is on your computer or network, and offers lasting answers when the Host can save them. The Host writes the text and owns the decision.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The [browser bundle](../browser-bundle/README.md) mounts this plugin. Without it, a request appears as an ordinary question with the same answers.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin adds a `conversation.composer` entry ahead of the generic question form and takes only a single question whose id is the browser's. It answers through the pending question, so cancellation and the deadline stay with the [question service](../../interaction/user-questions/README.md).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Approval card](../../client/ui-approval/README.md) — the shared presentation.
- [Site policy](../browser-cdp/README.md#use-this-package) — what an answer allows.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package presents approval requests in the browser and registers nothing model-facing.

#### KV Cache effect

None; showing a request does not alter a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **English and Chinese only** — other interface languages show the English question, because the Host supplies its text in two languages.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
