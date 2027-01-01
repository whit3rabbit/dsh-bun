# Docker images

Web UI images for `linux/amd64` and `linux/arm64`, published to [`followthewhit3rabbit/dsh-bun`](https://hub.docker.com/r/followthewhit3rabbit/dsh-bun).

| Tag | Branch | Contents |
|---|---|---|
| `latest` | `master` | Web UI, bash, git, curl, OpenSSH client, ripgrep, `bun` and `bunx` |
| `privacy` | `privacy` | The same, with DeepSeek telemetry off |
| `latest-browser`, `privacy-browser` | as above | Adds headless Chromium and the Playwright MCP browser tools |

Each release also has a fixed tag without the leading `v`, such as `0.4.1-alpha.1-bun1.5.0-r3-privacy` or `0.4.1-alpha.1-bun1.5.0-r3-privacy-browser`.

## Run

```sh
docker run -it --rm --name dsh -p 127.0.0.1:3080:3080 -v dsh-home:/home/dsh -v "$PWD:/workspace" followthewhit3rabbit/dsh-bun
```

Open the `http://localhost:3080/?token=…` address that it prints. The token changes at each start, and a browser stays signed in for 30 days. Anyone with the address can run commands in the container, so keep it private.

Ctrl+C stops it, and the same command starts it again. To run it in the background, replace `-it --rm` with `-d`. Docker then prints only an ID, and `docker logs dsh` shows the address.

### On a Mac

With Docker Desktop, add two options to the plain images. Without them, the agent's shell commands get "Permission denied" for everything in `/workspace`:

```sh
docker run -it --rm --name dsh --security-opt seccomp=unconfined --security-opt systempaths=unconfined \
  -p 127.0.0.1:3080:3080 -v dsh-home:/home/dsh -v "$PWD:/workspace" followthewhit3rabbit/dsh-bun
```

Landlock does not work on the folders that Docker Desktop shares from a Mac, and these options let `dsh` use [`bwrap`](#full-bubblewrap-bwrap-in-docker) instead. Without them, only a project in a Docker volume works.

**Do not add them to a `browser` image unless you open only trusted pages.** Chromium runs there without its own sandbox, and `seccomp=unconfined` lets a web page that breaks out of it make more system calls. Keep the project in a Docker volume instead, which needs neither option: replace `"$PWD:/workspace"` with `dsh-project:/workspace` and clone the project in the container.

### Data and arguments

`/home/dsh` holds sessions, credentials and settings; `/workspace` is the project the agent works in. The container runs as user 1000. On Linux, a mounted project must be writable by that user.

The arguments select what runs:

```sh
docker run --rm -it followthewhit3rabbit/dsh-bun bash
docker run --rm -e DEEPSEEK_API_KEY -v "$PWD:/workspace" followthewhit3rabbit/dsh-bun headless "run the tests"
docker run -d -p 127.0.0.1:3080:3080 followthewhit3rabbit/dsh-bun --patch /workspace/extra.yml
```

## Reach it from another machine

dsh answers only for `localhost` and the names you list. Put an HTTPS proxy in front, or mount a certificate and pass `--tls-cert` and `--tls-key`:

```sh
docker run -d -p 3080:3080 -v dsh-home:/home/dsh -v "$PWD/certs:/certs:ro" \
  -e DSH_PUBLIC_URL=https://dsh.example:3080/ -e DSH_TRUSTED_HOSTS=dsh.example \
  followthewhit3rabbit/dsh-bun --tls-cert /certs/chain.pem --tls-key /certs/key.pem
```

| Variable | Default | Meaning |
|---|---|---|
| `DSH_PUBLIC_URL` | `http://localhost:3080/` | Address printed in the log. Set it when you publish another port. |
| `DSH_TRUSTED_HOSTS` | none | Host names browsers may use, separated by spaces. |
| `DSH_PERMISSION_MODE` | `workspace-write` | `read-only`, `workspace-write` or `danger-full-access`. |

## Sandbox

The image ships with both Bubblewrap (`bwrap`) and the Landlock launcher. `dsh` probes `bwrap` once and falls back automatically to Landlock when Docker's security profile blocks user namespaces.

### Default (Landlock backup, zero extra privileges)

```sh
docker run -d --name dsh --cap-drop=ALL --security-opt no-new-privileges:true \
  -p 127.0.0.1:3080:3080 -v dsh-home:/home/dsh -v "$PWD:/workspace" \
  followthewhit3rabbit/dsh-bun
```

Under Docker's default seccomp profile, `bwrap` is blocked and `dsh` uses Landlock (needs Linux 5.13 or later on the host and no extra Docker privileges). File writes are confined; `network: 'none'` and `denyReadPaths` cannot be enforced by Landlock and report `enforcement: 'partial'`. Without Landlock or `bwrap`, `dsh` refuses shell commands; `DSH_PERMISSION_MODE=danger-full-access` leaves the container as the only boundary and also turns off approval prompts.

### Full Bubblewrap (`bwrap`) in Docker

To enable private PID namespaces, kernel-enforced `network: 'none'` (`--unshare-net`), and `denyReadPaths` (`--tmpfs --remount-ro` / `/dev/null` bind mounts) inside the container, allow namespace creation:

```sh
docker run -d --name dsh \
  --cap-drop=ALL --security-opt no-new-privileges:true \
  --security-opt seccomp=unconfined --security-opt systempaths=unconfined \
  -p 127.0.0.1:3080:3080 -v dsh-home:/home/dsh -v "$PWD:/workspace" \
  followthewhit3rabbit/dsh-bun
```

`systempaths=unconfined` is needed because `bwrap` cannot mount its own `/proc` while Docker hides parts of it. Without that option `dsh` stays on Landlock.

On Ubuntu 24.04 and other hosts whose AppArmor profile restricts unprivileged user namespaces, also add `--security-opt apparmor=unconfined`. Relaxing these enlarges the container's kernel syscall surface in exchange for per-command `bwrap` isolation (including network and secret-path denial). Keep Docker's default seccomp profile + Landlock if you prefer the narrower host-facing container boundary.

### In Kubernetes, or without any sandbox

The image needs no special permissions: it runs as user 1000, without capabilities, and under the default seccomp profile. On nodes with Linux 5.13 or newer and Landlock turned on, the agent's commands are sandboxed.

- **Volumes:** mount one at `/home/dsh` and one at `/workspace`, and set `fsGroup: 1000` so that the user can write to them.
- **`kubectl port-forward`** reaches only `localhost` in the pod. Set `args: ["--host", "127.0.0.1"]` for it. Leave that out if you use a Service, and set `DSH_PUBLIC_URL` and `DSH_TRUSTED_HOSTS` instead.

If neither Landlock nor `bwrap` can run, `dsh` still starts, but refuses the agent's shell commands. If you cannot change the container's permissions, set `DSH_PERMISSION_MODE=danger-full-access`. This also works on a Mac, instead of the two options, and keeps Docker's seccomp profile. **The agent then runs commands without a sandbox and without asking**, and can change everything that the container's user can, its settings and API keys included. Mount only what it may damage.

### Browser images

Avoid `--security-opt seccomp=unconfined` on the `browser` image unless you browse only trusted pages: Chromium runs with `--no-sandbox` there, so relaxing seccomp widens the syscall surface available to web page renderers. Prefer Docker's default seccomp + Landlock on `browser` images (and keep `--cap-drop=ALL --security-opt no-new-privileges:true` on both variants). On a Mac, that needs [a project in a Docker volume](#on-a-mac).

Chromium runs without its own sandbox, because Docker's default seccomp profile blocks the namespaces it needs. A page that breaks out of Chromium could read the files of the container's user, including saved credentials. Use the plain tags when you do not need a browser. All sessions share one browser.

## Limits

- There is no Node.js or Python. For MCP servers documented with `npx`, use `bunx`. To add packages, build an image `FROM followthewhit3rabbit/dsh-bun` and switch to `USER root` for the installation.
- Word and PowerPoint previews are unavailable: the images leave out the LibreOffice engine, which would add about 250 MB.
- The workflow tool has not been tested in the compiled executable, inside or outside Docker.

## Build

```sh
docker build --build-arg RELEASE_TAG=<release tag> --target slim -t dsh-bun docker
docker/test/smoke.sh dsh-bun slim
```

This needs a release that contains `dsh-runtime-*.tar.gz`. To build from source, run `bun run build:linux-runtime`, unpack the bundle for your architecture from `dist/linux-runtime` into a directory, and add `--build-context bundle=<directory>` instead of the build argument.

The sandbox check fails for amd64 images on Apple silicon, because the emulation does not provide Landlock.

[`docker.yml`](../.github/workflows/docker.yml) publishes after each release. It needs the repository secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`. Run it by hand with a release tag to rebuild that release on current Debian packages.
