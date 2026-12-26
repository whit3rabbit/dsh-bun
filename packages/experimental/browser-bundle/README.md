---
description: "Let the agent open and operate web pages in an installed Chromium browser."
kind: "package-bundle"
---

# @deepseek-ai/dsh-browser-bundle

English | [中文](README.zh.md)

## Summary

Give the agent a browser from the Plugins page. The bundle mounts the browser-use registration, the [built-in browser](../browser-cdp/README.md), and its [sidebar panel](../client-ui-browser-cdp/README.md). It ships switched off in Web and Desktop, adds no runtime of its own, and needs an installed Chrome, Edge, Brave, or Chromium.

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

Open **Plugins** and switch on **Browser**. The agent can then open sites on this computer. To let it ask for other sites, turn off **Local only** on the bundle's **Settings** tab, which writes to the profile's `cordis.patch.yml`. [Settings without a field there](../browser-cdp/README.md#use-this-package), such as `disableChromiumSandbox`, go in the same row:

```yaml
- id: browser-cdp
  config:
    disableChromiumSandbox: true
```

The built-in `chat` preset does not offer the browser tools. Another browser provider cannot run beside this bundle; the second one fails to start.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`cordis.patch.yml`](cordis.patch.yml) inserts three Host rows. Their tools register in the global tool layer, so every preset without its own tool list receives them. Later profile patches can override the rows by id.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Built-in browser](../browser-cdp/README.md) — site rules, configuration, and limits.
- [Browser use](../../../docs/subsystems/browser-use.md) — other providers.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [built-in browser](../browser-cdp/README.md), which owns the guidance, tools, and results.

#### KV Cache effect

The layer adds no request content directly. Switching the bundle changes the tool list, which invalidates the cached prefix of a live Session once.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The [limits of the built-in browser](../browser-cdp/README.md#known-limitations-and-deferred-work) apply.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
