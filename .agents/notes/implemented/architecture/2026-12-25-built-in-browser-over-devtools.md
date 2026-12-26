# Agent Note: Drive an installed browser over the DevTools protocol

Status: implemented

English | [中文](2026-12-25-built-in-browser-over-devtools.zh.md)

## Problem

Every browser provider needed something the Plugins page could not supply: a Playwright or Stagehand runtime, model credentials, or a separate program. None of them limited where a page may connect. An agent that reads untrusted pages could be led to the harness's own port, to services on the user's network, or to a site the user never agreed to.

## Decision

[`browser-cdp`](../../../../packages/experimental/browser-cdp/README.md) drives a Chromium browser that is already installed, speaking the DevTools protocol directly, and ships in an [optional bundle](../../../../packages/experimental/browser-bundle/README.md) that is off by default. It brings no third-party dependency and downloads nothing. It is one more provider of the shared [`browserUse`](../../../../docs/subsystems/browser-use.md) registration with its own tools; no shared browser action API is added.

**The proxy enforces addresses, and `Fetch` enforces sites.** Every browser connects only through a loopback proxy inside the harness, which resolves each name, checks all its addresses, and connects to one it checked. DevTools `Fetch` interception decides which site a tab may open, because only it knows that a request is a navigation. Neither can replace the other: `Fetch` does not see WebSockets, and the proxy sees only a host and port for HTTPS. A committed page is checked once more, because Chromium can show a prefetched page without a new request.

**Site approval limits navigation, not page content.** Once the user allows one public site, pages may load from any public address. The harness's own address stays refused, and an address on the user's computer or network needs its own approval.

**The provider reads the harness's own names itself.** A profile patch replaces a row's entire `config`, so a protection placed in the bundle's configuration would disappear as soon as a user changed an unrelated field.

**Chromium is controlled over a pipe.** Any local process can drive a debugging port. The pipe also ends the browser when the harness is killed, which matters because Desktop stops its engine with SIGKILL.

**A running browser is used through a context of its own.** Chromium lets a DevTools client create a browser context with its own proxy. Attach mode uses one, so the address rules hold there too. The cost is that the agent cannot use the sign-ins of the person who runs that browser. Only debugging addresses on this computer are accepted: the protocol has no authentication, and a remote browser could not reach the proxy.

**The live view has its own socket.** Pictures go over a WebSocket route for owner logins, not over the typed Remote stream, which carries no binary data and shares its queue with the conversation. Chromium sends a picture only after the last one was drawn, so nothing queues for a slow viewer. The panel keeps its own strip of tabs inside one sidebar tab, because the agent opens and closes pages while the user arranges the sidebar.

## Alternatives considered

**Check addresses in `Fetch` alone.** One mechanism, but it misses WebSockets, and Chromium resolves the name again after the check, so a name that changes its answer passes.

**Ask before each address a page contacts.** Ordinary pages load from many hosts. Repeated questions would train users to accept them.

**Expire an approval after two minutes or one page load.** The permission would end in the middle of filling in a form. Computer Use already asks for the Session or permanently.

**Keep signed-in profiles.** Convenient, but a page that misleads the agent would then act with the user's accounts. Each browser starts empty.

**Work in the existing tabs of a running browser.** The agent would have the person's sign-ins, but Chromium's proxy setting belongs to the whole browser, so only navigation could be checked and pages could reach any address.

**Package Playwright MCP in the bundle.** It would grow every installation and add no address policy.

## Consequences

An approved page, or JavaScript the agent runs in it, can send data to any public server. The provider's documentation says so, and the default `localOnly` avoids it.

When the harness itself uses an outbound proxy, that proxy resolves public names, so their addresses are not checked.

The provider owns protocol details that a browser library would hide, such as frames, dialogs, and popups. Its tests against a real browser cover them, but they skip where none is installed, and CI does not run them.

Two browser providers cannot run together. The second fails to register, so a user of Playwright MCP must leave this bundle off.
