---
description: "Plugin registry page on the Plugins page: the npm registry or mirror plugins are installed from."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-plugin-registry

English | [中文](README.zh.md)

## Summary

Open **Plugins → Plugin registry** to install plugins from your own npm registry or mirror instead of the public one.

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

Enter the address under **Default npm registry**, such as `http://localhost:4873/`, and save. The next installation uses it, in the app and in `dsh plugin`; no restart is needed. When that registry fails or does not have a package, the public registry is not asked instead, unless `fallbackRegistries` of [plugin-manager](../../boot/plugin-manager/README.md) lists it. **Reset to default**, or an empty field, returns to the registry configured for npm on the machine running the app.

The address must start with `http://` or `https://` and carry no user name, password, query, or fragment. A registry that needs a login reads its token from `~/.npmrc` on that machine.

To redirect only the `@deepseek-ai` packages, add `@deepseek-ai:registry=https://npm.example.com/` to that `~/.npmrc` instead; a scope rule takes precedence over this page.

A self-hosted registry must either fetch missing packages from npmjs, which Verdaccio does by default, or hold the plugins you install with their dependencies, plus `@deepseek-ai/schemastery`, `@deepseek-ai/cosmokit`, and `@standard-schema/spec`, which every profile depends on. An official add-on is requested at exactly the running DSH version.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half is an empty `apply`, present only so the package holds a Loader row. The browser half registers into `plugins.item` while the Host serves the `plugin-manager` namespace. The form writes that namespace's `registry` field and leaves its other fields alone. The page contacts no server.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [plugin-manager](../../boot/plugin-manager/README.md) — the service that owns the setting and the order registries are asked in.
- [ui-plugin-manager](../ui-plugin-manager/README.md) — the Plugins page and its install dialog.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side settings surface that registers no model surface.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The address is not tested on save** — a wrong one is reported by the next installation.
- **One address for all packages** — a registry for a single package scope is set in `.npmrc`.
- **English and Chinese copy** — other interface languages show English.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
