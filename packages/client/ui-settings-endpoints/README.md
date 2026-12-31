---
description: "The vendor-neutral Models page in Settings: local servers, gateways, and hosted providers, their API keys and models, and the default model."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-endpoints

English | [中文](README.zh.md)

## Summary

Open **Settings → Models** to connect a model server on your machine, a gateway such as OpenRouter, or a hosted provider, choose which of its models to use, and set the model that new sessions start with. The page replaces [`ui-settings-models`](../ui-settings-models/README.md) in the privacy build and shows no vendor account or sign-in.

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

With no endpoint saved and no model available, the app opens a prompt that leads to this form; **Later** closes it. A plugin with its own page for adding a model can [name that page](#name-the-first-run-page) instead.

Choose **Add endpoint** and pick a **Service**:

| Service | What to enter |
| --- | --- |
| **Custom:** OpenAI-compatible (Chat Completions or Responses) | Base URL with its version path, such as `http://localhost:11434/v1`, an API key if the server needs one, and at least one model. The form opens on Chat Completions, which most local servers and gateways speak. |
| **Custom:** Anthropic-compatible (Messages) | Base URL without `/v1`, an API key if the server needs one, and at least one model. |
| **Local servers** | At least one model. The name and the server's usual address are filled in; change the address if yours differs. |
| **Gateways, Hosted** | An API key, and at least one model when the app does not ship the service's model list. A link leads to the service's key page where one is known. |

OpenAI and Anthropic are always listed. Plugins add the other named services with [`ctx.piAiProviders.offer()`](../../llm/llm-pi-ai/README.md#offer-providers-for-configuration); choosing one only fills in the form. A service whose address you enter can be added more than once.

**Fetch models** asks the server for its list. IDs can also be typed. For a custom server, or a listed one that normally needs no key, leave **API key** empty: the endpoint is stored with `keyless: true` and requests carry no key. A listed service still uses a key already stored under its name. An endpoint saved by an earlier version with the key `none` keeps sending it. An endpoint configured in `cordis.patch.yml` without a key, such as one that signs in with a header, can be edited without entering one.

Each model of a compatible endpoint has a context window, a maximum output, and switches for images and reasoning levels. Limits the server does not report are copied from the installed OpenAI and Anthropic catalogs when the model ID matches. For any other model the context window is 128,000 tokens, or the size that the service's offer states. Correct it when the server's limit differs, because the app compacts a conversation by this number. A local server often loads a model with less context than the model supports. Both limits accept forms such as `32768`, `128K`, and `1M`, where K is 1,000 and M is 1,000,000.

**Default model** at the top of the page applies to new sessions. The first endpoint sets it on save.

**Auxiliary model** writes session titles and does other small tasks. It follows the conversation's model until you choose another one; the endpoint of a chosen model then receives the text those tasks need. **Automatic** appears instead when `cordis.patch.yml` lists candidates for the [`auxiliary-model`](../../llm/auxiliary-model/README.md) row.

**Remove** deletes the endpoint and the key entered for it. A key stored under a name this page did not choose stays, because another feature may use it.

<a id="name-the-first-run-page"></a>
### Name the page the first-run prompt opens

A browser plugin that registers its own `settings.section` page calls `ctx.provide('modelSetupPage', { section: '<its section id>' })`. The prompt's button then opens that page and does not start the endpoint form. The name is read when the user presses the button, so load order does not matter, and it ends with the plugin. Without a named page the prompt opens the form above. It also does so, with a warning in the browser console, when no page with that id is registered. Only one plugin can name a page; a second one fails to load.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half is an empty `apply`, present only so the package holds a Loader row. The browser half registers into `settings.section` under the id `models`, which `ui-settings-models` also uses, so a composition enables one of the two. It also registers the `settings.onboarding` step `model-endpoint`, which completes without showing anything once an endpoint is saved, a model is available, settings are read-only, or the read fails.

Endpoints are entries of the `llm-pi-ai` namespace's `providers` dictionary. The page writes individual fields, so headers, timeouts, and other fields it does not show survive an edit. The default model is the `agent-default-model` namespace, and the auxiliary model is the `auxiliary-model` namespace. Choosing an auxiliary model clears its reasoning effort, because the new model may not offer that level.

A save stores the key, then the endpoint, then the default model. A typed key goes first so that the endpoint never becomes selectable without it. If a later step is refused, the form stays open and a second save continues with the same endpoint. The endpoint write names the settings revision the form was opened at, so a change made elsewhere is reported before it is overwritten.

The models of a service that ships with the app, and the copied limits, come from the catalog installed with [`llm-pi-ai`](../../llm/llm-pi-ai/README.md), without a network request. **Fetch models** is the only action on the page that contacts a server: the address in the form, or OpenRouter, whose list is read live because it changes between releases.

A new Chat Completions endpoint is stored with `compat.supportsStore: false`, unless its offer sets other switches, because the adapter otherwise sends OpenAI's `store` field, which strict servers refuse. An edit leaves `compat` as it is.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-settings-models](../ui-settings-models/README.md) — the page this one replaces.
- [ui-settings](../ui-settings/README.md) — the settings shell, its sections, and the shared settings mirror.
- [llm-pi-ai](../../llm/llm-pi-ai/README.md) — the adapter that serves the endpoints and lists their models.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side settings surface that registers no model surface.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Services that need more than a key** — providers such as Amazon Bedrock and Google Vertex AI are configured in `cordis.patch.yml` and then appear here for editing.
- **One auxiliary model for every task** — the model of a single task and the auxiliary reasoning effort are set in `cordis.patch.yml`.
- **English and Chinese copy** — other interface languages show English.
- **Fixed reasoning levels** — the switch offers low, medium, and high; other levels are configured in `cordis.patch.yml` and are kept while the switch is untouched.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
