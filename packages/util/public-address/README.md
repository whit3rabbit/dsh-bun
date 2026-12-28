---
description: "IP address classifier for Host packages that must keep untrusted input from reaching loopback, private, or other non-public addresses."
kind: "package-library"
---

# @deepseek-ai/dsh-public-address

English | [中文](README.zh.md)

## Summary

`dsh-public-address` tells a caller whether an IP address is on the public internet. Use it before a request whose destination comes from a page, a message, or a model, so that input cannot reach this host or its network. The caller owns name resolution, exceptions, and the refusal message.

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

Pass a resolved address, never a host name:

```ts
import { isPublicAddress } from '@deepseek-ai/dsh-public-address'

console.log(isPublicAddress('93.184.216.34')) // true
console.log(isPublicAddress('::ffff:127.0.0.1')) // false
console.log(isPublicAddress('example.com')) // false: not an address
```

Check every address a name resolves to, and connect to one of the addresses you checked. A second lookup can return a different address.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The refused ranges are loopback, private, link-local, carrier-grade NAT, multicast, and reserved addresses. An IPv6 address that carries an IPv4 address is also judged by that IPv4 address.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Address ranges and the classifier |
| [`tests/public-address.spec.ts`](tests/public-address.spec.ts) | Public, local, and embedded IPv4 cases |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Utility package map](../README.md) — the other shared primitives.

-----

<a id="model-experience"></a>
## Model Experience

None, as this address classifier registers nothing model-facing.

#### KV Cache effect

Nothing here enters a model request, so provider cache reuse is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No name resolution** — a check made on a name before another component resolves it again does not prevent DNS rebinding.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
