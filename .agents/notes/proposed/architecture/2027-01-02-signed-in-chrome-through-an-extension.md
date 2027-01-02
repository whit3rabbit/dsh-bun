# Agent Note: Let an agent work in the user's signed-in Chrome through an extension

Status: proposed

English | [中文](2027-01-02-signed-in-chrome-through-an-extension.zh.md)

## Problem

The [built-in browser](../../implemented/architecture/2026-12-25-built-in-browser-over-devtools.md) starts empty for each Session. An agent cannot use it for work behind a sign-in, such as an issue tracker, a mailbox, or an admin page.

That note rejected signed-in profiles and the tabs of a running browser, for two reasons: a page that misleads the agent would act with the user's accounts, and only navigation could be checked. The capability is still wanted, and at least one existing extension offers it without asking for approval. This note asks whether we can offer it with approval for each site, and what would be lost.

## Proposal

**The earlier decision stands for the built-in browser.** Its first reason has not changed: no design here stops a misled agent from using an account on a site that the user allowed. Its second reason is weaker than it was. An extension can now set request rules for one tab, and Chrome 142 and later ask the user before a public page reaches the local network.

Recommendation, in this order:

1. **Try a persistent profile for the built-in browser first.** The user signs in there only to the accounts the agent needs. The address proxy, the control pipe, and the separation from the harness's page all remain. This needs its own note.
2. **Build our own extension only if that is not enough**, for example because of single sign-on or a password manager. It is a separate experimental provider, off by default, and does not use `chrome.debugger`.
3. **Do not recommend an existing extension that works without approval.**

The central choice is `chrome.scripting` with optional host permissions instead of `chrome.debugger`. Chrome then enforces the approved sites itself. With `chrome.debugger`, only our own code would, because that API ignores host permissions.

### What was tested

A throwaway extension ran in Chrome for Testing 160 on macOS, headless, against local test pages. Everything else about Chrome in this note comes from its documentation or is marked as not verified.

| Question | Result |
|---|---|
| Can `chrome.scripting` read a page or frame of a site without permission? | No, Chrome refuses |
| Can `chrome.debugger` read such a page? | Yes, including its cookies |
| Does a `chrome.debugger` click at a position reach a frame of another site? | Yes, as a real click |
| Does a tab rule stop a link, a script, or a redirect to another site? | Yes, before the request is sent |
| Does a tab rule stop a page that the destination's own service worker answers? | No, but the extension still cannot read it |
| Does a tab rule stop a WebSocket? | Yes, when the rule matches its address as written |
| Does a tab rule stop a request of the page's own service worker? | No |
| Does a tab rule cover a new tab that the page opens? | No. A second rule, for requests that the approved site starts in unknown tabs, stopped it |

### Site approval

- **Unit:** one exact `https://` origin, for one Session, at one of two levels: read, or read and act. Local addresses and plain `http://` are refused in the first version. Saved "always allow" answers are left out.
- **Question:** the harness only says that a request waits in Chrome. The user answers in the extension's side panel, which shows the site, the level, and the agent's reason. Chrome adds its own prompt the first time, and accepts such a request only after a click there.
- **Two checks:** the engine applies the block list and its own addresses, and the extension checks its own list of grants before each action. Neither trusts the other's answer alone.
- **Frames:** each frame needs approval for its own origin. Others are listed by origin only, without content.
- **Redirects and links:** a `declarativeNetRequest` session rule blocks every main-page request of the agent's tab except to approved origins. When a page arrives anyway, the extension stops and reports it.
- **New tabs:** the agent works only in tabs that it opened or that the user handed over with a click in the extension. A tab that a page opens belongs to the user until then. The second rule from the table would close this gap. It would also block the user's own new tabs from that site during the run, so its use is an open question.

The user can grant the extension all sites in Chrome's settings. Chrome's check is then gone and only ours remains, so the side panel must say so.

### What replaces the address proxy

Nothing replaces it completely. Chromium's proxy setting covers the whole profile, so using it would redirect the user's own browsing.

| Built-in browser | Signed-in Chrome |
|---|---|
| The proxy checks every connection | Tab rules check addresses as written, but not requests of a page's service worker |
| The harness resolves a name and connects to the address it checked | Not possible: an extension rule sees the name, not the address |
| A local address needs approval | Chrome's own question, which the user may have answered for that site before |
| A WebSocket is refused by address | A tab rule refuses it by name |
| WebRTC cannot pass the proxy | Not covered |
| `localOnly` keeps pages on this computer | No equivalent |

In both, an approved page can send data to any public server. Here that data can come from the user's accounts. The first version therefore has no tool that runs JavaScript written by the model.

### Pairing

Chrome's native messaging connects the two. Chrome starts a small relay from our installation and talks to it over standard input and output. The relay connects to a socket of the engine inside `$DSH_HOME`.

- **Web page:** it has no port to connect to, and the extension accepts messages from no page and no other extension.
- **Another extension:** Chrome starts the relay only for the extension id named in its manifest file.
- **Another local program:** the engine listens and the relay connects. A program that reaches the socket can therefore pretend to be a browser, but cannot command the extension. To do that, it must replace the relay's manifest or the socket.
- **The agent's own commands:** the sandbox limits writes, so they cannot replace either file. By default it does not limit reads, so a stored pairing key is no secret from them. A Session with full access can do everything that the user can. On Windows, a named pipe is not protected by the write rules, so this needs a test.
- **Consent:** the user confirms once, in the extension and in the harness, that this Chrome profile and this engine belong together. Both keep a key and prove it to each other at each connection, without sending it.

The relay's manifest goes into a folder of Chrome, outside `$DSH_HOME`. It is written only on the user's click, and removed when the user disconnects or uninstalls. Chrome and the engine must run on the same computer. Docker, SSH, and remote access are not supported.

### Keeping the harness out of reach

The harness's page is often open in the same Chrome, signed in as its owner. An agent that could operate it could approve its own requests.

- The engine and the extension both refuse the harness's addresses, including `--trusted-host` and `--public-url`, and no answer can lift that. The extension never asks Chrome for permission there, so Chrome refuses too.
- Chrome lets the extension act only on approved web origins. Its side panel and Chrome's own prompts are not among them.
- Without `chrome.debugger` there are no clicks at a position, so a harness page inside another page cannot be clicked. The harness should also refuse to be shown in a frame.
- Another harness on this computer is not known to the engine. Refusing all local addresses covers it, but not one behind a public name.
- Computer Use works on the screen and could click Chrome's prompt. A Session must not have both.

### Sessions, and how the user stops it

One Session at a time holds the connection, as in the attach mode of the built-in browser. Cookies belong to the whole profile, so separate tabs would not separate two Sessions: one could sign the other out.

- **See:** the agent's tabs are in a named tab group, the toolbar icon shows a badge, and the side panel lists approved sites and recent actions. A mark drawn inside a page is no proof, because the page can remove it. Chrome shows its own warning bar only for `chrome.debugger`, so this design has none.
- **Stop:** a button in the side panel works without the harness. It ends the connection, the grants, and the tab rules. A click or edit that already happened stays.
- **Lost connection:** the extension stops acting and drops the grants. Rules in Chrome remain until the next start or until the browser closes, which blocks too much rather than too little.

Only one provider can use the shared [`browserUse`](../../../../docs/subsystems/browser-use.md) registration today. Running this beside the built-in browser needs a choice for each Session, which is an open question for that service.

### Permissions, distribution, and updates

| Permission | Why |
|---|---|
| `scripting` | Read and operate approved pages |
| `declarativeNetRequest` | Tab rules |
| `webNavigation` | Learn about frames, arrivals, and new tabs |
| `nativeMessaging` | The relay |
| `sidePanel`, `storage`, `tabGroups` | Questions, grants, and visible tabs |
| `https://*/*`, optional | Requested for one site at a time |

`debugger`, `<all_urls>`, `cookies`, `webRequest`, `downloads`, and clipboard access are left out. `debugger` cannot be optional, so adding it later would change what every user agreed to. It would need a second extension.

- **Chrome Web Store:** on Windows and macOS, users can install a packed extension only from there, unless an administrator sets a policy. It gives a fixed id and automatic updates. Review usually takes days and can take weeks, and longer with broad permissions. Acceptance is not certain, and the data rules need a privacy policy.
- **Unpacked:** for development only. It does not update itself and needs developer mode.
- **Versions:** the store updates the extension and the engine is pinned, so both sides state a protocol version and refuse one they do not know.
- **Account:** whoever controls the store account can send code to every signed-in browser. It needs two owners, strong sign-in, and a reproducible package.

### What it cannot do

- Scripted clicks are not real input. Some sites ignore them, and file choosers, drag and drop, and editors drawn on a canvas may not work.
- Screenshots need `<all_urls>` or a click on the extension for each tab, so the first version has none.
- Page dialogs, downloads, and uploads are left out.

### Steps

1. Write the note for a persistent profile, and try whether common sites allow signing in there.
2. If that is not enough, try scripted input on ten real sites, with a test account. Stop if most of them fail.
3. Test the relay and its socket on macOS, Windows, and Linux, including from a sandboxed command.
4. Make the harness's page refuse to be framed, and settle how a Session chooses its browser provider.
5. Build the read level: pairing, approval, tab rules, side panel, and stop.
6. Have the design and code reviewed for security, then submit the extension to the store as unlisted.
7. Add the act level after the read level was used for some time.

## Alternatives considered

**Recommend `dsh-plugin-chrome-controller`.** [This MIT-licensed plugin](https://github.com/cyberofficial/dsh-plugin-chrome-controller) exists today and does far more than our first version would: real input, frames, dialogs, screenshots, downloads, and spreadsheets. Its author maintains it and describes its limits openly. Version 0.2.1 was read for this note, but not run. By design it asks for no approval of sites or ordinary actions, its site filter is off by default, and it treats the harness's own page as reachable. That is the opposite of what this note needs, and a filter on top would not change it. A user who chooses it anyway should use a separate Chrome profile with only the needed accounts, turn on the whitelist without the harness's address, open the harness in another browser or the Desktop window, and treat the pairing code as a password.

**Build our own on `chrome.debugger`.** It gives real input, screenshots, and dialogs, and its `Fetch` domain could reuse the navigation check of the built-in browser. The Chrome team itself [wrote](https://developer.chrome.com/blog/debugger-enterprise-policy-restrictions) that filtering by origin cannot securely restrict it. One mistake in our checks would open every account, and a click at a position can land in a frame of another site.

**Use Chrome's own remote debugging of a running browser.** Since Chrome 144 the user can allow it in `chrome://inspect`, and Chrome asks at each connection. There is no extension to maintain, but the permission covers the whole browser, including the harness's page.

**Set a proxy through the extension.** It would restore the address check, but for all of the user's browsing. When the harness stops, the user would be offline.

**Connect over a port of the harness.** It is simpler than a relay and works remotely. Any program can take the port while the harness is not running, so the extension would have to verify who answers. Web pages can also try the port.

**Ask before every action.** It limits a misled agent best, but a form has many steps, and repeated questions train users to accept them. The two levels are the compromise.

## Acceptance criteria

- Without approval, no content of a site reaches the model, including from frames, after redirects, and in new tabs. A test in a real Chrome shows each case.
- The harness's page cannot be read or operated under any of its names, and no setting changes that.
- A sandboxed command cannot command the extension or approve a site.
- Stop works while the harness is not running, and leaves no rule in the user's tabs.
- The documentation says first that an approved site is used with the user's account.

## Risks

- **A misled agent acts with real accounts.** Approval limits where, not what. A page on an approved site can hold text from strangers, such as a comment or a message.
- **Data leaves through other tools.** What the agent reads in a mailbox it can send with a shell command or a web request. Site approval does not cover them. A Session that reads signed-in pages may need approval for those tools too, which this note does not design.
- **The model provider receives private pages**, and the Session log stores them.
- **Requests can leave before we stop them**, from a page's service worker or in a new tab, with the user's cookies.
- **Upkeep.** A store account, reviews, and Chrome's changes cost time even when we change nothing.

Not verified:

- Chrome's local network question, which was only read about
- Behavior in a normal window, in Brave or Edge, and on Windows or Linux
- Whether sites accept a sign-in in a persistent profile of the built-in browser
- Whether scripted input is enough for real sites
- Whether Chrome asks again after the extension gave a permission back
- Whether the store accepts such an extension
