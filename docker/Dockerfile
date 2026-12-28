# syntax=docker/dockerfile:1
# Web UI images built from the runtime bundle of a GitHub release (scripts/package-runtime.ts).
#   slim     shell, search, git, terminals, image attachments and the Landlock sandbox
#   browser  slim plus headless Chromium and the Playwright MCP browser tools
#
# docker build --build-arg RELEASE_TAG=<tag> --target slim docker
# Add `--build-context bundle=<directory holding an unpacked bundle>` to use local files instead of a release.
ARG DEBIAN_IMAGE=debian:trixie-slim

FROM --platform=$BUILDPLATFORM ${DEBIAN_IMAGE} AS bundle
ARG RELEASE_TAG
ARG RELEASE_URL=https://github.com/whit3rabbit/dsh-bun/releases/download
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl
WORKDIR /download
# The checksum comes from the same release, so it catches damaged downloads, not a replaced release.
RUN set -eu; \
    : "${RELEASE_TAG:?pass --build-arg RELEASE_TAG=<release tag>}"; \
    case "$TARGETARCH" in \
      amd64) triple=x86_64-unknown-linux-gnu ;; \
      arm64) triple=aarch64-unknown-linux-gnu ;; \
      *) echo "No release bundle exists for $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    file="dsh-runtime-$triple.tar.gz"; \
    url="$RELEASE_URL/$RELEASE_TAG/$file"; \
    curl -fsSL --retry 5 --retry-all-errors -O "$url" -O "$url.sha256"; \
    sha256sum -c "$file.sha256"; \
    mkdir /bundle; \
    tar -xzf "$file" -C /bundle --no-same-owner
WORKDIR /bundle
RUN mv /bundle/* / && rmdir /bundle

FROM ${DEBIAN_IMAGE} AS slim
# procps: process inspection and what agents expect; tini: reaps processes that tool calls leave behind.
# bubblewrap is included so containers run with namespace/seccomp permission get full bwrap confinement
# (private PID namespace, network: 'none', denyReadPaths); default Docker runs fall back to Landlock automatically.
RUN apt-get update \
  && apt-get install -y --no-install-recommends bubblewrap ca-certificates curl git openssh-client procps tini \
  && rm -rf /var/lib/apt/lists/* /var/cache/debconf/* /var/log/apt /var/log/dpkg.log
# The executable loads its native modules and ripgrep from its own directory.
COPY --from=bundle /dsh /rg /opt/dsh/
COPY --from=bundle /node_modules /opt/dsh/node_modules
COPY --chmod=755 bin/ /usr/local/bin/
RUN ln -s /opt/dsh/dsh /opt/dsh/rg /usr/local/bin/ \
  && useradd --create-home --uid 1000 --shell /bin/bash dsh \
  && install -d -o dsh -g dsh /workspace /home/dsh/.dsh \
  && mkdir -p /opt/dsh/documents/deepseek-harness \
  && ln -s /workspace /opt/dsh/documents/deepseek-harness/default-workspace
# The Web UI starts its terminals with $SHELL.
ENV HOME=/home/dsh SHELL=/bin/bash LANG=C.UTF-8
USER dsh
WORKDIR /workspace
EXPOSE 3080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --start-interval=1s CMD ["dsh-healthcheck"]
ENTRYPOINT ["tini", "--", "dsh-entrypoint"]

FROM slim AS browser
USER root
# Mesa's software renderer is a third of the installed size. Headless Chromium renders with its own SwiftShader.
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium-headless-shell fonts-liberation \
  && rm /usr/lib/*-linux-gnu/libLLVM.so.* /usr/lib/*-linux-gnu/libgallium-*.so /usr/lib/*-linux-gnu/libz3.so.* \
  && rm -rf /var/lib/apt/lists/* /var/cache/debconf/* /var/log/apt /var/log/dpkg.log
# Same version as packages/experimental/browser-use-playwright-mcp.
ARG PLAYWRIGHT_MCP_VERSION=0.0.80
RUN mkdir -p /opt/playwright-mcp && cd /opt/playwright-mcp \
  && HOME=/tmp/bun-home bun add --exact --ignore-scripts "@playwright/mcp@$PLAYWRIGHT_MCP_VERSION" \
  && rm -rf /tmp/bun-home
COPY browser.patch.yml /etc/dsh/browser.patch.yml
ENV DSH_IMAGE_PATCH=/etc/dsh/browser.patch.yml
USER dsh

# `docker build` without --target builds the last stage.
FROM slim
