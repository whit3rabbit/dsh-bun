---
description: "Program lookup for Host packages that start programs while a repository with untrusted contents is open: it ignores the PATH entries that the repository can fill."
kind: "package-library"
---

# @deepseek-ai/dsh-trusted-path

English | [中文](README.zh.md)

## Summary

`dsh-trusted-path` finds programs on `PATH` without the entries that the contents of an opened repository can fill. Use it before the Host starts a program by name outside the sandbox. Otherwise `.` or a folder of the repository on `PATH` lets the repository supply that program, including the sandbox runner itself.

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

Name every directory whose contents are untrusted: the directory the Host started in, the workspace, and any other root that a confined command can write.

```ts
import { trustedExecutable, trustedPathEnvironment } from '@deepseek-ai/dsh-trusted-path'

const untrusted = [process.cwd(), '/home/me/project']
const bwrap = trustedExecutable('bwrap', untrusted) // '/usr/bin/bwrap', or undefined
const env = trustedPathEnvironment(process.env, untrusted) // for a child such as git, which looks up its helpers
```

Start a program by the path that `trustedExecutable` returns. A bare name is looked up again at launch, and a relative entry then selects from the child's working directory. For a program that must come with the system, pass `homeDirectories()` as `writable`, so that the home directory never supplies it; `trustedPathEnvironment` takes the same argument. Pass `trustedPathEnvironment` to a child that starts further programs. Code with a `ctx.subprocess` service calls [`trustedExecutable()` and `trustedPathEnv()`](../../subprocess/subprocess/README.md) instead, which also cover remote execution.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

An entry is dropped when it is relative, or when it lies inside a named directory a repository that encloses one, or the `node_modules` of any directory above one, compared both as spelled and with symlinks resolved. A directory that contains the home directory excludes nothing but its `node_modules`, because that would also exclude the programs the user installed there. Directories passed as `writable`, which a confined command can write, have no such exception, because the command may have put a program there. The file system root excludes only the home directory then, or nothing when it is the home directory, because otherwise no installed program would remain. `trustedExecutable` also skips a link to a program in an excluded directory, which `isTrustedProgram` tests for a lookup of the caller's own. The entry with the link stays on PATH, because it can hold other programs, so a child that looks a program up itself can still find that link. When no entry remains, `PATH` names the null device, because POSIX lookup reads an empty `PATH` as the current directory. The functions are synchronous, so a caller can look a program up and start it without yielding.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | PATH filter, environment copy, and program lookup |
| [`tests/trusted-path.spec.ts`](tests/trusted-path.spec.ts) | Relative, enclosed, symlinked, and home directory cases |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Utility package map](../README.md) — the other shared primitives.

-----

<a id="model-experience"></a>
## Model Experience

None, as this program lookup registers nothing model-facing.

#### KV Cache effect

Nothing here enters a model request, so provider cache reuse is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Only named directories are untrusted** — an absolute entry inside a workspace that the caller did not name, or in another directory that untrusted code can write, is kept.
- **No memory of earlier commands** — a program that a command wrote below the home directory counts as installed again once a caller no longer names that directory as `writable`.
- **POSIX lookup only** — `trustedExecutable` does not try Windows executable extensions.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
