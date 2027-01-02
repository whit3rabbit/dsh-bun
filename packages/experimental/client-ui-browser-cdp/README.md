---
description: "Show the built-in browser in the sidebar, ask before the agent opens a new site, and edit its settings."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-browser-cdp

English | [中文](README.zh.md)

## Summary

This plugin is the Web UI of the [built-in browser](../browser-cdp/README.md). A sidebar panel shows the agent's tabs live, and you can click and type in them. Requests to open a new site appear on the shared approval card above the prompt. A settings form edits the site rules and the choice of browser.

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

**Panel.** **Agent browser** opens in the right sidebar when the agent opens a page, or from the sidebar's **+** menu. It has its own strip of tabs, an address field, and back, forward, and reload buttons. The page keeps its size when the panel is resized, and the picture is scaled; **Fit page to panel** gives the page the panel's size. An address you enter follows the same site rules as the agent's. Your tab choice lasts until the agent changes tabs. Switching tabs clears the previous address draft and any pending result from that tab.

**Pick an element.** The pointer button in the toolbar lets you show the agent what you mean. The element under the mouse gets a frame with its name, and a click adds it to your message: its handle for the browser tools, its kind and size, a CSS selector, and the address of the page. With the keyboard, Tab moves through the page, Enter picks the focused element, and Escape cancels. The page gets no clicks and no text meanwhile, and nothing is sent until you send the message. Names and addresses come from the page, so they are shortened to one line, marked as data, and cannot name a skill or another Session.

**Approval card.** The card names the site, says when its address is on your computer or network, and offers lasting answers when the Host can save them. The Host writes the text and owns the decision. A page's `confirm` dialog uses the same card, without lasting answers. A `prompt` dialog uses the ordinary question form, which has a text field.

**Settings.** The form is on the **Settings** tab of **Plugins › Browser**. Changing the window, program, or debugging address closes open agent browsers.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package has a Host half and a Client half with separate TypeScript projects. The [Host half](src/index.ts) exposes `ctx.browserCdp` to the Client as Remote methods and a stream of tab changes. The [Client half](src/client/mount.ts) registers the panel, the card, and the form. Pictures and input use one WebSocket per shown tab ([`page-connection.ts`](src/client/page-connection.ts)), which reconnects until the tab is gone. The panel discards input until it draws the first picture from each connection.

The Client half adds a `conversation.composer` entry ahead of the generic question form and takes only a single approval question whose id is one of the browser's. It answers through the pending question, so cancellation and the deadline stay with the [question service](../../interaction/user-questions/README.md).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Right sidebar](../../client/ui-sidebar-right/README.md) — where the panel lives.
- [Approval card](../../client/ui-approval/README.md) — the shared presentation.
- [Site policy](../browser-cdp/README.md#use-this-package) — what an answer allows.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package presents the browser, its approval requests, and its settings to the user and registers nothing model-facing.

#### KV Cache effect

None; showing the browser or a request does not alter a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **English and Chinese questions only** — other interface languages show the English question, because the Host supplies its text in two languages.
- **A picture, not a page** — text in the view cannot be selected or read by a screen reader.
- **Native controls** — an open select list, a file dialog, or a date picker does not appear in the picture.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
