---
name: omp-headless-page-verification
description: "Verifying a local web page in a private headless Chromium from omp eval (viewport, dark mode, reduced motion, more contrast, 200% text, no JS) without touching the user's own browser. Only when the user asks for a hidden browser in the conversation; all other browser work goes through the relay"
---

# Headless page verification from omp eval

Use when the user asks, in the conversation, for a hidden browser to check a local page (dev or `next start`): layout widths, light/dark, reduced motion, more contrast, 200% text, JavaScript off, animation state. Without that ask the rule in `~/.omp/agent/RULES.md`, "Browser relay", holds: all browser work goes through the relay, in a tab of your own in the user's browser.

## Open a private headless browser, when the user asked for one

`browser.open` without `app` goes to the user's own browser through the relay (the result says "on relay"), so name the hidden browser in the call:

```js
const CHROME = `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const tab = await browser.open({ name: 'check', app: CHROME, argv: ['--headless=new', '--user-data-dir=/tmp/omp-check-chrome', '--hide-scrollbars'], url: 'about:blank' });
```

Since oh-my-pi 18.19.0 `app` is one word or a program path and the program's arguments go in `argv`. The path above is Playwright's Chrome for Testing on a Mac. Where that program is not installed, `app: "chromium"` opens oh-my-pi's own managed Chromium (by its own instructions; not tried here).

A running `omp.browser.headless` service may have no page targets (`cdp_url` then fails with "No page targets"). `page.setContent` from `about:blank` can hang; `goto` an HTML page of the same origin first. `setContent` fails on an SVG document ("Only HTML documents support open()").

When the page under test is a public site, pass `allowed_domains: ['<its host>', '127.0.0.1']` to `browser.open` so its trackers are not called from the test.

## Emulation that sticks

- `tab.emulate({ viewport: { width, height, deviceScaleFactor }, colorScheme: 'dark' | 'light', reducedMotion: 'reduce' | '' })`. Reset reduced motion with `''`; the value `'no-preference'` leaves reduce ON. Emulate merges, so pass every field each time.
- `deviceScaleFactor` does not change `devicePixelRatio` here: it stayed 1.25 whatever was asked, and screenshots came out 1.25 times the viewport. Layout in CSS pixels is still right.
- Browser zoom cannot be emulated directly. To show a page as a browser zoomed to Z would show it, emulate a viewport of the window's width and height divided by Z, capture, and resize the capture to the window's width.
- Puppeteer `page.setViewport` and `page._client().send('Emulation.setEmulatedMedia', …)` inside `tab.run` do not override omp's own emulation; use `tab.emulate`.
- `prefers-contrast` is not supported by `tab.emulate` or `page.emulateMediaFeatures`. Inside ONE `tab.run`: `const s = await page.createCDPSession(); await s.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-contrast', value: 'more' }, { name: 'prefers-color-scheme', value: 'dark' }] }); await page.goto(url); …measure…; await s.send('Emulation.setEmulatedMedia', { features: [] }); await s.detach();`
- 200% text: `page._client().send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } })` (persists); reset with 16. Container queries in `em` resolve against the container's own font size (often 17px body text, not 16).
- JavaScript off: in one `tab.run`, `page.setJavaScriptEnabled(false)`, `goto`, `page.evaluate` still works, then re-enable.

## A headless check does not show what the user sees

The private browser is at 100 percent zoom. The user's own browser keeps a zoom level per address, and a local address (`127.0.0.1`, `localhost`) may be zoomed while the public site is not, so a preview can look smaller to them although every measurement matches (seen once: 80 percent on `127.0.0.1`, set months earlier). Before the user compares a local preview with a public site, read `devicePixelRatio` and `innerWidth` in their tab through the relay (read-only, `target` with no `url`) and compare with a tab on the public site; on a Retina Mac 2 is 100 percent. Chromium stores the levels in the profile's `Preferences` file under `partition.per_host_zoom_levels` (zoom = 1.2 to the power of `zoom_level`; `last_modified` is microseconds since 1601). The zoom is the user's setting: report it, do not change it.

## Useful probes

- Animation state: `document.getAnimations()` → `playState`, `animationName`, `effect.target`.
- Hidden tab without a second window: `Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'))`, then restore. Say in the report that it was simulated.
- `text/...` selectors also match `visibility: hidden` text and time out; click by evaluating `[...document.querySelectorAll('button')].find(b => b.textContent.startsWith(name)).click()`.
- Words split mid-word: for each text node word, `Range.getClientRects()` with more than one distinct `top` means a break inside the word.

## Closing

- Close with `browser.close({ name, kill: true })`.
- Then `pgrep -fl 'Google Chrome for Testing'` must print nothing. An `open` or `goto` that timed out can leave its Chrome running with no named tab left to close (one ran unnoticed for sixteen hours). Stop it with `pkill -f -- '--user-data-dir=<its temp folder>'` and delete that folder.
