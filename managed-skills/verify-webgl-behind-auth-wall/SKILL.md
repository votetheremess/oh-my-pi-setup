---
name: verify-webgl-behind-auth-wall
description: "Visually verify and tune a WebGL/canvas surface that sits behind a sign-in a script cannot pass, by compiling the shaders and bundling the real renderer, then driving them over CDP in the user's own browser."
---

# Verifying a WebGL surface behind an auth wall

The problem: a canvas surface renders only after a sign-in that a script cannot
pass, so there is nothing to screenshot.

Do NOT edit the auth guard to see pixels, and do NOT copy a session token between
origins. Both turn a visual check into a security defect. Use the three steps below
instead. They give real evidence about the shader and the coordinate math without
touching product auth.

## Step 1. Compile and link every pass in a real context

Dump the exact source the GPU will see, then compile it in a real browser. A
structural summary or a reviewer reading GLSL is much weaker evidence.

Write a tiny script that imports the shader modules and writes each assembled
source to a file, run it with `npx tsx`, then in the browser:

```js
const gl = document.createElement('canvas').getContext('webgl2');
gl.getExtension('EXT_color_buffer_float');
// compile vertex + each fragment, then LINK: a program can compile and fail to link
gl.getShaderInfoLog(sh);      // must be empty, not just COMPILE_STATUS true
gl.getProgramInfoLog(program);
// then enumerate what actually survived
gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
gl.getActiveUniform(program, i).name;
```

The active uniform list is the useful part. Diff it BOTH ways against the names the
component sets: a uniform declared and never set silently reads zero, and a uniform
set that no program declares means a rename drifted. Do that diff in plain code,
not by eye.

## Step 2. Bundle the real renderer and drive it directly

Do not reimplement the render loop for the harness, and do not add a page to the
product. Bundle the real modules for the browser and expose one function:

```bash
npx esbuild /tmp/entry.ts --bundle --format=iife --target=es2020 \
  --outfile=/tmp/bundle.js --alias:@=/abs/path/to/repo
```

The entry imports the real renderer, the real assembled shaders and the real pinned
parameters, applies the same uniform conversions the component applies, and hangs a
`drive(input)` function on `window`. Then over CDP: `about:blank`, inject a canvas,
`tab.evaluate(bundleSource)`, and call `window.__drive(...)` with hand-set boxes.

This verifies the shaders, the renderer, the uniform conversions and the coordinate
transform. Only the React lifecycle stays out of scope, so say that when reporting.

## Step 3. Attach to the user's own browser

The relay usually fails here. Read the debug port off the running browser instead:

```bash
ps ax -o pid=,command= | grep -i remote-debugging-port
curl -s http://127.0.0.1:<port>/json/list   # pick the tab by title
```

Then open with the browser tool using `app.cdp_url`. Notes that cost time otherwise:

- `page.on('console')` works; `tab.on` does not exist.
- A screenshot fails with "tab is not visible" until `await page.bringToFront()`.
- Use `{ silent: true }` when looping over screenshots, then read back the few that
  matter.

## Tune from frames, never from taste

This is the payoff. Render a matrix of candidate parameter values at the REAL
geometry the product will have (measure the actual gaps and box sizes first), then
look at them. Two failures found this way that no test would have caught:

- A merge/blend constant expressed as a fraction of canvas height, set from
  intuition, produced a blend region over 100 pixels tall and fused two shapes into
  one slab at every window size.
- A ramp driving merge strength was stepped at the same speed as the geometry it
  merged, so the effect was weakest exactly when the shapes were closest and the
  intended neck never formed. The ramp has to outrun the geometry.

`smin(d, d, k)` equals `d - k/4`. Any boolean that switches a smooth-minimum merge
on at full strength moves the whole silhouette by `k/4` in one frame. Ramp the
merge width from zero instead of flipping a flag.

Record the chosen value AND the rejected one in a comment, with the reason, so the
next person does not revert it to the intuitive number.
