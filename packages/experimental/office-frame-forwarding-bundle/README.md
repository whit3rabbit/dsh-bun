---
description: "Experimental native read-only Office preview."
kind: "package-bundle"
---

# @deepseek-ai/dsh-office-frame-forwarding-bundle

English | [中文](README.zh.md)

## Summary

Office read-only preview draws Word, Excel, and PowerPoint files with the LibreOffice engine that the desktop app ships, in its window and in a browser. It is off until you enable it; enabling or disabling it in Plugins applies live, like other optional bundles. On Linux the existing PDF and spreadsheet preview remains.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

Open **Plugins**, select **More** beside **Experimental plugins**, and switch on **Office read-only preview**; once on, it also appears on the main list. Native DOCX, XLSX, and PPTX viewing supports selection, zoom, scrolling, and presentation playback. Unsupported formats and unavailable native rendering retain the existing PDF or spreadsheet fallback. File access remains subject to workspace authorization.

<a id="understand-the-implementation"></a>
## Understand the implementation

[`cordis.patch.yml`](cordis.patch.yml) enables the Web composition’s `frame-forwarding` row independently of Computer use and loads [Office preview](../client-ui-office-frame-forwarding/README.md). Where Desktop provides shared textures, Office preview and application casting use one receiver; elsewhere Office preview sends its frames as pixels.

<a id="model-experience"></a>
## Model Experience

None, as this bundle contributes document preview UI and no model context or Session events.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Native preview supports macOS and Windows; the Linux engine has no interactive renderer. The standalone executable alone and the Docker images do not contain the engine, so Word and PowerPoint previews are unavailable there and Excel files use the browser spreadsheet viewer. Office editing, saving, and recovery are outside this bundle’s preview capability.
- The producer the Office Host plugin starts must speak the frame-forwarding protocol version and handshake capabilities of the receiver this bundle's frame-forwarding package ships.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

None.

</details>
