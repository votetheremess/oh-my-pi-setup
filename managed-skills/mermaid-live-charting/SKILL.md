---
name: mermaid-live-charting
description: "Build and present Mermaid diagrams in a real browser via mermaid.live, without a repo write. Use when asked to draw, chart, or diagram something for a human to look at, especially large multi-band flowcharts. Encodes the pako URL format, the view-vs-edit rule, and six layout gotchas learned the hard way."
---

# Presenting Mermaid charts on mermaid.live

For diagrams a human will actually look at, rendered in their own browser, with no repo write.

## Build the URL yourself, do not type into the editor

mermaid.live encodes the whole diagram in the URL fragment. Construct it directly; never
drive the CodeMirror editor.

```js
const zlib = require("zlib");
function mermaidLiveUrl(code, { edit = false, panZoom = false, theme = "default" } = {}) {
  const state = { code, mermaid: JSON.stringify({ theme }, null, 2),
                  autoSync: true, rough: false, updateDiagram: true, panZoom };
  const d = zlib.deflateSync(Buffer.from(JSON.stringify(state), "utf8"), { level: 9 });
  const b64 = d.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `https://mermaid.live/${edit ? "edit" : "view"}#pako:${b64}`;
}
```

Round-trip it once with `zlib.inflateSync` before trusting it.

## Land the human on `/view`, not `/edit`

`/view` has no sidebar, no code pane, no buttons, and a white background. `/edit` shows a
source pane and a Sample Diagrams panel that is pure noise for someone who is only reading.

Default to `/view` unless the person says they want to edit the source. Keep the `/edit` URL
in your pocket and offer it, do not open it.

`panZoom: false` on the view URL makes the SVG render at natural size capped to the container
width, which is what you want. `panZoom: true` leaves it un-fitted.

The light theme is stored per browser profile in `localStorage` under `mode-watcher-theme`.
If the view page comes up dark, load `/edit` once, click the button whose accessible name is
exactly `Switch to light theme`, then go back to `/view`. The preference persists.

## Verify geometry with the DOM, never by squinting

Screenshots at fit-to-window scale are too small to judge. Measure instead.

```js
const svg = document.querySelector('svg[aria-roledescription="flowchart-v2"], svg#graph-div');
const box = id => { const e = [...svg.querySelectorAll('g.node')]
  .find(g => g.id.includes('flowchart-' + id + '-')); return e && e.getBoundingClientRect(); };
```

Assert the things you claim: boxes ascend left to right, a band sits below another, each
cluster holds the expected number of children, no `Syntax error` text in the body.

## Six gotchas, each of which cost a rebuild

**1. Arrows into nested clusters point at the wrong box.** An edge from a free node into a
node inside a cluster inside a cluster gets routed to the outer boundary and drawn as a long
diagonal that visually lands on a neighbour. Measure the arrowhead against every candidate
node before believing it. Fix by co-locating instead: put the annotation *inside* the same
cluster as the thing it describes, so no arrow is needed. If you must keep a long edge, label
it with its target ("from step 4") so the text carries the meaning.

**2. Use invisible links for placement.** `A ~~~ B` creates the rank relationship without
drawing anything. Ideal for putting a band above or below another with no misleading arrow.
Confirm it rendered invisible: the path should have class `edge-thickness-invisible` and
computed `stroke: none`.

**3. `direction` inside a subgraph is ignored when the subgraph has no internal edges.** A
box of unconnected nodes will stack along the outer direction regardless. Chain them with
`~~~` to force the inner axis.

**4. You cannot force one free-standing box left of another in a `TB` chart.** Two
disconnected components get packed wherever dagre likes. Wrap both in a parent subgraph with
`direction LR`, then style the wrapper invisible (`fill:#ffffff,stroke:#ffffff`). Leave a
comment naming the wrapper so the next reader knows what it is.

**5. Alternating directions across nesting levels does work.** Outer `TB`, a band `LR`, then
each column `TB` renders correctly four levels deep. Verify it rather than assuming.

**6. HTML tables render, but mermaid's stylesheet kills cell borders.** `<table>` inside a
node label survives sanitisation, and `white-space:nowrap` in an inline style is respected,
but `border` is overridden and computes to `0px`. Add `!important`:

```
style='border:1px solid #9c9683 !important;padding:3px 8px !important;white-space:nowrap !important'
```

Then confirm via `getComputedStyle(td).borderTopWidth`. Keep cell text to a few words and
split long lists across rows; `nowrap` prevents wrapping but will widen the box instead.

## Layout that reads well for big charts

- One bordered band per concern, and a title on every band.
- For a pipeline, give each step its own small cluster holding its cards stacked vertically.
  Co-location beats arrows for "this belongs to that".
- Reference material (legends, tables, caveats) goes in a band at the bottom, in a row rather
  than one tall column, so it never competes with the flow.
- Say on the chart what the chart does not cover. A diagram read as complete when it is
  partial is worse than no diagram.

## Housekeeping

- Save the source to a temp path (`/tmp/<name>.mmd`) and hand that over alongside the link.
  The source is the durable artefact; the URL can exceed 6,000 characters and will be
  truncated by terminals.
- The tab dies if the person closes it. Reopen with `action: "open"` against the existing
  `cdp_url` rather than spawning a new browser.
- `tab.screenshot` throws `not visible` when the person is on another tab. Retry with
  `page.bringToFront()`, and fall back to DOM measurement only, which always works.
