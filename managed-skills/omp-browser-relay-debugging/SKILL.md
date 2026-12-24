---
name: omp-browser-relay-debugging
description: "Diagnosing failures of oh-my-pi's browser relay (\"No omp browser relay found\", \"Selected tab is not ready\", \"No page targets available\", detached frames, tabs vanishing from the shared list) and driving difficult pages through it: taking over and opening tabs, forms that undo scripted input, the AWS console, PDF viewers, pages inside cross-origin frames, lists that show only a part, passkeys in background tabs. Use when the relay misbehaves, before a passkey step, or when a page ignores scripted clicks or typing."
---

# oh-my-pi's browser relay: how it works, what breaks it, what helps

The rules for working in the user's browser (whose tabs, what stays open, who signs in) are in `~/.omp/agent/RULES.md`, "Browser relay". What is special about this computer's browser is in `~/.omp/agent/AGENTS.local.md`.

## How it works (omp 19)

- The browser's add-on, named "omp", starts a small program while the browser runs: `omp browser-relay native-host`, through the launcher `~/.omp/browser-relay/native-host` and the entry `sh.omp.browser.json` in the browser's `NativeMessagingHosts` folder. That program serves the relay on a port it picks itself. `ls ~/.omp/browser-relay/endpoints` shows `<process number>-<port>` for each live relay, and a chat finds it by itself.
- Probes: `curl -s http://127.0.0.1:<port>/json/version` names the versions of the relay and of the add-on. `/json/list` lists the tabs it shares; print hosts only, because full addresses can hold tokens.
- Several browser profiles can run the add-on, and then each has a relay of its own. `browser.targets()` lists the pages of all of them, and `target` finds a page in whichever relay has it. But a new tab opens in the relay that started last, which can be the wrong profile. So where a profile is meant (`AGENTS.local.md` says which is for what), find its port by the tabs in `/json/list` and pass `app: "http://127.0.0.1:<port>"`.
- `omp browser-relay install` writes the add-on into the profile that was used last (`--profile=<folder>` for another one), and stops and starts a running browser for that, unless `--no-chrome` is given (read in 19.7.1). So ask the user first. The add-on of omp 18 has to be removed in the browser before it.
- omp 18 and older worked another way: a chat started the relay itself on the fixed port 9224 (or the port set on the add-on's options page), and an older add-on (0.1.0) connected to it. A browser can go on running the old add-on's stored worker although the files on disk are new, and a browser restart alone did not replace it. That worker keeps knocking on `ws://127.0.0.1:<that port>/ext`, and the profile has no entry in the `endpoints` folder. `chrome.runtime.getManifest().version` does not show this, because it names the files on disk. Answer the knock from a small WebSocket server that accepts only the origin `chrome-extension://<add-on id>` (the id is in `sh.omp.browser.json`):
  - First send the text frame `{"t":"reload"}`. The worker reloads its add-on, and a few seconds later the new relay appears in the `endpoints` folder.
  - No new relay, and the worker knocks again: it is an early build of 0.1.0 that does not know this frame. It does take commands of the form `{"t":"rpc","id":<n>,"op":...}` after its `hello`, and answers each with `rpcResult`. Send `createTab` with `url: "chrome-extension://<add-on id>/options.html"` and `active: false`, wait a second, `attach` with the `tabId` it returned, then `send` with that `tabId`, `method: "Runtime.evaluate"` and `params: { expression: "setTimeout(() => chrome.runtime.reload(), 300)" }`. This needs no click and no browser restart (worked in Brave with omp 19.8.12).
  - A profile without an open window did not knock: open one first.
- A browser inside a sandbox (Flatpak, Snap) cannot start the program from there, so no relay is found. What this computer does instead belongs in `AGENTS.local.md`.

## Taking over and opening tabs

- Take over a tab that is open: `browser.open({ name, app: "relay", target: "<part of its address or title>", persist: true })`, without `url`, because a `url` moves the user's tab to another page.
- Open a tab of your own: `browser.open({ name, url, app: "relay", persist: true })`. A page the user will type in is opened the way `RULES.md` says: a real click on a link in a tab you hold, then taken over by name.
- `browser.close({ name })` closes a tab you opened and lets go of one you took over; letting go takes the tab out of the relay's group, so the user has to drag it back. Call it only when the user asks. A repeated `browser.open` with the same `target` takes a tab over again in place.
- A page you did not take over can be driven raw from a run in another tab: `const p = (await browser.pages()).find(p => p.url().includes("<part>"))`, then `p.evaluate`, `p.mouse.click(x, y)`, `p.keyboard.press`, `p.screenshot`. The `tab.*` helpers stay bound to the tab of the run. Tabs that a site opens itself are reached the same way.
- A tab opened with `browser.newPage()` inside a run is closed when the run ends, unless it is taken over by name with `persist: true` right after.

## What an error means

- **"No omp browser relay found":** the browser is closed, the add-on is off, or its program did not start. Look with `pgrep -af "browser-relay native-host"` and in the `endpoints` folder.
- **"Selected tab is not ready; retry after it loads":** a browser restart restored the tab and it has not been shown since, or the browser put it to sleep. Showing the tab once on the screen is enough. A chat that already failed on it keeps failing at once until it drops its handles with `browser.close({ all: true })` (tabs opened with `persist: true` stay open) and opens the tab again.
- **"Attempted to use detached Frame", "Execution context is not available in detached frame", "Target ... no longer available":** the page moved on or closed under the chat. Take the tab over again; if it is gone from `/json/list`, it is gone, so open it anew.
- **A tab vanishes from `/json/list` while it is still open:** the relay could not attach to it, or the browser ended the connection (the user pressed Cancel on the "started debugging this browser" bar, which lets go of all tabs at once, or opened the developer tools). The relay hides the tab until its address changes.
- **"Cannot access a chrome-extension:// URL of different extension":** the browser refuses a debugger on a tab that holds a frame of another extension. Password managers, mail-alias tools and sidebars put such frames on pages with sign-in, payment or form fields, which ends a session within seconds. What helps, best first: the user switches that extension off for the site; attach only while no pop-up of it is open; read the data with one short in-page `fetch` instead of holding the tab; or use the browser's own debugging port (below).
- **A page whose main thread hangs:** taking the tab over and `tab.evaluate` time out, while screenshots still work. Over the relay's raw connection, `Target.setDiscoverTargets {discover: true}`, then `Target.attachToTarget {targetId, flatten: true}` and `Page.reload` bring it back.

## What the relay cannot see

- **PDFs.** The browser's PDF viewer is itself an extension, so a click that opens a PDF in the page ends the session. Find the file's address in the page or in its requests and fetch the bytes in the page (`fetch`, `arrayBuffer`, base64), then write the file locally.
- **Cross-origin frames.** `page.frames()` does not list them and nothing can be evaluated inside, though a screenshot shows them and mouse clicks land. Find how the page makes the frame's address (often a token for one use) and open that address as a tab of its own.
- **The rest of a long list.** Many sites keep only the visible rows in the page. Read the data the page was built from instead of scrolling: a `response` listener, or the scripts of the page (Next.js: `self.__next_f.push([1, "..."])`; unescape the string with `JSON.parse`, strip the `NN:` prefix, parse the rest).
- **A session that ended.** Some portals answer an expired session with their sign-in page, and code then reads that page as a result. After every `goto`, check that the address is not the sign-in page.

## Pages that ignore a script

- **React-controlled fields** undo every plain write. Text fields: call the prototype's own setter (`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v)`, `HTMLTextAreaElement` for a text area), then dispatch bubbling `input` and `change`. "Illegal invocation" means that the selector hit something else, such as a label with the same id. Selects: that is not enough; call the component's own handler, `el[Object.keys(el).find(k => k.startsWith("__reactProps$"))].onChange({ target: { name, value }, currentTarget: { name, value }, type: "change", preventDefault() {}, stopPropagation() {} })`. Fields that depend on another one (state after country) need a wait and a new look at their options.
- Fill, check and submit in one run, because a redraw between runs can clear the form. Before the submit, list the fields where `el.willValidate && !el.checkValidity()`. Afterwards prove it by the new address, the confirmation text and a screenshot.
- **The AWS console (Cloudscape):** `tab.click` and `handle.click()` time out. Dispatch a bubbling `MouseEvent("click")` in the page, or click with the mouse at a rectangle measured in the same run. Headers that expand are `span[role=button]`, not buttons; a rectangle of zeros means that the panel is closed. Tiles hide an `input[type=radio]` of size zero: click the input and read `.checked` again.
- **Background tabs:** some pages save nothing while their tab is hidden (`document.visibilityState === "hidden"`): the click runs and no request goes out. Bring the tab to the front, use real input events, and prove the save by the request (`Network.requestWillBeSent`) or by loading the page again. Put the tab that was in front back.
- Some sites answer a scripted submit with a misleading refusal, such as "name is unavailable". Before believing it, let the user press the button once.
- Sites with strict bot protection can lock the user out after a few automated visits ("Failed to fetch" at sign-in). Ask before working through such a site, never make its tabs from a script, and leave "I am human" boxes to the user unless they said otherwise.

## Passkeys in a background tab

A password manager's extension offers its passkeys only on a page that was loaded while its tab was in front (seen with one widely used manager). A page that loads in the background never gets that link, also after the tab is shown, and every passkey request then goes to the operating system's own dialog, whose Cancel fails the request of the site. So before a passkey step: bring the tab to the front, then reload it. Never move a background tab to a passkey page.

A probe that opens no dialog, run in the page with the tab in front: listen for window messages, call `PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()` and wait 1.5 seconds. Messages of the extension mean that the link is alive.

## The browser's own debugging port

When the user started the browser with `--remote-debugging-port=9222`, the raw protocol there reaches every tab of every profile, also the ones the relay lost to another extension's frame. Pick the page from `http://127.0.0.1:9222/json/list`, open its `webSocketDebuggerUrl` from a script, and use `Runtime.evaluate` (`returnByValue`, `awaitPromise`), `Page.navigate` and `Input.insertText`. It is the user's real, signed-in browser, so read before you act.

## In the eval tool

- A JavaScript cell stops after 30 seconds by default, and that ends the whole kernel with all its variables. For long work set the cell's `timeout` and the run's own.
- Where `tab.ref("eN").click()` times out on a link, click with the mouse at the element's rectangle in CSS pixels. Screenshots are scaled: compare the picture's width with `innerWidth` before turning a point in the picture into a click.
- No playwright or puppeteer has to be installed for any of this.
