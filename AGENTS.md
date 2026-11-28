# Working on lit-isoflow — agent guide

You are in a Lit web component: a viewer/editor for isometric infrastructure
diagrams, React-free port of Isoflow/FossFLOW, published on npm. Plain ES
modules with JSDoc — **there is no build step**; what is in `src/` is what
ships.

Pick your document:

- **Embedding the component in an app** → [docs/integration.md](docs/integration.md)
  (bundling, icon packs, saving, theming, PDF/Word export). Do not re-derive
  what it already covers.
- **Changing the component itself** → this file.
- API surface → [README.md](README.md). History and intent behind past
  changes → [CHANGELOG.md](CHANGELOG.md), which is unusually explanatory.

## The map, and the one rule that matters most

```
src/
  lit-isoflow.js        the component: DOM rendering, layers, interaction loop
  render-svg.js         HEADLESS renderer: pure JS → SVG string, no DOM at all
  scene.js              deriveScene(): model → scene (pure), shared by both
  utils/renderer.js     geometry: projections, hit-testing, paths — shared, pure
  config.js             tile geometry constants, zoom bounds — shared
  theme.js              light/dark palettes — shared
  schemas.js            zod model schema (interchangeable with Isoflow JSON)
  editor/modes.js       interaction state machines (cursor, lasso, drag, …)
  editor/mutations.js   in-place model mutations
```

**Two renderers, one geometry.** `lit-isoflow.js` (DOM) and `render-svg.js`
(headless) must produce the same picture; they share `scene.js`,
`utils/renderer.js`, `config.js`, `theme.js`. Consequences:

- A visual change (layer order, label placement, colours) must land in
  **both** renderers, or exported documents stop matching the editor. The
  exception is runtime interaction feedback that is not part of the document:
  the `pulse()` flow animation is drawn by `lit-isoflow.js` only and the headless
  renderer ignores it on purpose — a pulse is an interaction, not something an
  exported SVG/PDF should freeze mid-scroll. Do not "fix" its absence there.
- **Never put viewport-dependent logic in the shared files.** The headless
  renderer runs where there is no viewport (Node, CLIs, PDF pipelines):
  viewport culling in `scene.js` would export empty diagrams. Culling lives in
  `lit-isoflow.js` only, and that is deliberate.
- New geometry helpers go in `utils/renderer.js` **only if pure** (see
  `tileToScreen`/`screenToIso`, which are exact inverses, locked by a
  round-trip test).

## Invariants — each one broke something once

1. **Tile geometry constants never change.** `UNPROJECTED_TILE_SIZE = 100`,
   `PROJECTED_TILE_SIZE ≈ {141.5, 81.9}` (`config.js`): model coordinates in
   the wild depend on them.
2. **Mutations replace objects, never edit them in place**
   (`{ ...item, ...updates }` in `editor/mutations.js`). The render
   memoisation (`guard()` in the node layer) uses object identity as its
   change signal; an in-place edit renders stale nodes with no error.
3. **A node's template depends on exactly four things**: view item, model
   item, resolved icon, theme. Adding a fifth dependency inside
   `_renderNode`/`_renderNodeLabel` without adding it to the `guard()` array
   silently freezes that aspect. This contract is what keeps interaction
   independent of model size (~60 fps at 10 000 nodes).
4. **Element colours belong to the diagram, not the interface.** The theme
   repaints chrome only (background, grid, labels, halos); node/connector/zone
   colours come from `model.colors`. Do not theme them.
5. **Headless export defaults to `theme: 'light'`** — an export is a
   document, not a screen; it must not depend on the generating machine.
6. **Icons are inlined as `<symbol>`/`<use>` in SVG output.** pdfmake cannot
   decode nested `<image href="data:…">` and draws _nothing_, silently.
7. **Layer order** (component and SVG alike): rectangles < grid < cursor
   < connectors < textBoxes < nodes < connectorLabels < nodeLabels
   < controls. Labels sit **above all icons** on purpose (a label's only job
   is to be readable); within a layer, isometric painter's order (high x+y
   first — SVG by document order, DOM by z-index).
8. **The selection band is a screen-aligned rectangle**; capture is computed
   in screen space via `tileToScreen`. Do not "simplify" it back to tile
   bounds — that was the original design and users found it alien.
9. **The zoom floor (0.01) is that low on purpose** — thousands of nodes only
   fit on screen at a few percent. `fit()` measures painted content
   (`getContentBox`), not the tile bounding box (~3× overestimate).
10. **The component never mutates the model you hand it** (works on a
    `structuredClone`), and a bad model never throws — it paints the error
    and fires `model-error`.
11. **A render path never searches the model arrays.** Nodes read their model
    item and icon through `_modelItem()` / `_icon()`, id indexes invalidated
    in `_resyncScene()` and rebuilt on first use. A `find` per node made a
    render cost (nodes on screen × nodes in the model): 120–170 ms per zoom
    step at 5 000 nodes. Anything that replaces `_workingModel` must go
    through `_resyncScene()`, or the indexes go stale with no error.
12. **No CSS `transform` per node.** Icons are placed by `left`/`bottom`, node
    labels by the zero-width `.label-slot`. A transform per element is one
    more paint property for the browser to track per node, and layerization
    is what remained once the script was fast. The slot has no width on
    purpose: `exportPng` crops on every element with a non-empty box.
13. **Zoom and `fit()` glide only on a light scene** (`ANIMATED_MAX_PIECES`:
    nodes on screen + their labels + connectors). The CSS transition
    re-layerizes every scene layer at each step — free at 1 000 pieces,
    ruinous at 5 000. Do not make it unconditional again.
14. **`import * as z from 'zod'`, never `import { z }`.** zod 4's `z` export
    carries every locale; esbuild ships it whole (561 kB against 199).
15. **A pulse is runtime state, not model** (`_pulses`, pruned in
    `_resyncScene()`): no `model-updated`, no undo entry, nothing exported.
    Its dash geometry is pure and tested (`getPulseDashes`).
16. **Every list in the schema goes through `list()`, never a bare
    `z.array`** (`schemas.js`). It bounds the length (`MAX_MODEL_ELEMENTS`)
    and stops after 100 issues. A bare array yields one issue per junk entry
    with no cap: a hostile model exhausted memory (GHSA-mrhx-c7xc-m3w5), and
    past ~125 000 issues in a nested element zod throws a `RangeError`. A new
    kind of element also has to be added to the count in `viewsWithinBudget`.

## How interaction works

`editor/modes.js` holds per-mode state machines (`entry`/`exit`/`mousemove`/
`mousedown`/`mouseup`) receiving `{ uiState, scene, isRendererInteraction }`.
Things that bite:

- **A mode change made by a handler takes effect on the _next_ event.**
  `_handleMouseEvent` resolves the handler before running it. A drag therefore
  needs two mousemoves before mutations flow.
- `isRendererInteraction` is true only when the event's `composedPath()`
  includes the component. `mousedown`/`mouseup` in Cursor mode require it.
- `uiState` is a facade (`_uiStateFacade()` in the component): modes read
  `mode/mouse/scroll/itemControls/selection/shiftHeld/viewport` and write
  through `actions.*` only. Extend the facade rather than reaching into the
  component.
- Selection semantics worth knowing before touching them: nothing is decided
  at mousedown (press may become a drag); a plain click on the selected
  element cycles down the tile's stack (`getItemsAtTile`), and pressing a
  tile whose stack contains the current selection grabs _the selection_ (that
  is what lets a zone under an icon be dragged). `DRAG_ITEMS` takes an array.
- Undo/redo is gesture-level: `_beforeMutation` snapshots once per gesture
  (`_historyOpen`), closed on mouseup — N mutations in one drag are one undo.
- The mouse listeners live on `window`, and a `mouseup` can be lost: a native
  HTML5 drag swallows it, and so does a release outside the window. A
  `mousemove` with `buttons === 0` while a mousedown is armed is treated as
  that missing `mouseup`.

## Testing

- `pnpm run check` = eslint + **prettier check** + `node --test`. Run it
  unfiltered before pushing: CI fails on formatting alone, and piping through
  grep has masked exactly that failure before.
- `node --test` bare — no globs, no directory argument (not portable; CI is
  Node 22).
- Unit tests target the pure layers (`geometry`, `scene`, `render-svg`,
  exported helpers from `modes.js`). The component itself is exercised
  end-to-end.
- `pnpm run test:e2e` builds the demo and loads it in headless Chrome
  (`e2e/smoke.mjs`, no dependency, run by CI): every page loads, and the
  component behaviours that have no pure layer to test — pan, pulse, zoom,
  model errors, the size limit, export. A change to the component gets its check there. It
  lives outside `test/` because `node --test` runs everything under `test/`.
- **E2E**: build the demo (`vite build demo`), drive it in an offscreen
  Electron `BrowserWindow`, dispatch real events. Hard-won rules:
  - Aim at tiles **closed-loop**: `screenToIso` floors, so probe the affine
    basis over a large span, then correct against
    `component._mouse.position.tile` until it matches.
  - Dispatch mouse events **on the component** (`bubbles: true, composed:
true`), not on `window` — `isRendererInteraction` fails otherwise.
  - Two mousemoves minimum for a drag (mode-change lag above).
  - Labels and layers are `pointer-events: none`: `elementsFromPoint` cannot
    prove stacking — compare DOM layer order (`compareDocumentPosition`).
  - The screenshot is evidence: capture and _look at it_; counters alone have
    lied (a "working" feature selecting via the wrong geometry).
- Without Electron, headless Chrome driven over the DevTools protocol does
  the same job (`--remote-debugging-port`, `Runtime.evaluate`,
  `Page.captureScreenshot`). Two traps:
  - **CSS animations do not advance under `--virtual-time-budget`.** Anything
    waiting on `animationend` needs real time; to capture a frame mid-flight,
    pause the animation and set `currentTime` (`getAnimations()`).
  - **A build that passes says nothing about the demos.** A bundler upgrade
    once left all three crashing on load with a green build: load the pages
    and read the exceptions.
- **Performance is measured, not argued.** Drive the stress demo: every node
  on screen, a burst of zoom steps 60 ms apart, frame rate and worst frame;
  run master and the branch back to back. A CPU profile gives the script
  hotspots, a `devtools.timeline` trace the browser's share (Layerize,
  Paint). A rendering change is checked pixel by pixel against master.

## Workflow

- One branch per issue, PR titled for the change, body explains _why_, ends
  with `Closes #N`. CI green, then **the maintainer tests the demos by hand
  before merging** — do not merge on your own initiative.
- **Everything published on GitHub is in English**: issue and PR titles and
  bodies, comments, commit and merge messages.
- PRs are **squash-merged**, subject `type: summary (#PR)`. Never delete the
  base branch of a stacked PR before retargeting it: GitHub closes the PR.
- **The lockfile is written with pnpm 9**, the version CI installs with
  (`npx pnpm@9 …`). `pnpm update` also rewrites the ranges of runtime
  dependencies in `package.json`: put back the ones you did not mean to move.
- A new demo page has to be declared in `demo/vite.config.js` and linked from
  `demo/index.html`, or it silently vanishes from the build.
- **Everything for one change — code, CHANGELOG, README, docs — lands on that
  change's own branch, in the same commit or right beside it.** Do not write
  the code on a feature branch and the docs somewhere else "for convenience":
  when the maintainer merges the PR, the docs must come with it.
- **An integration branch is a pure merge, never an edit surface.** When a
  consumer needs two open PRs combined in their `link:` checkout, build
  `integration/a+b` by merging the feature branches and nothing more. If a
  fix or a doc line is missing, add it **on the source branch**, then re-merge
  — never commit it straight onto the integration branch. (Editing the
  integration branch directly means the PRs ship incomplete, and the next
  re-merge conflicts with your own stray commit. That mistake cost a stash,
  a hand-split, and a conflict once — this note is the receipt.)
- `CHANGELOG.md` under `[Unreleased]`, in the same explanatory register as
  the existing entries (what, why, the trade-offs assumed).
- Demo texts are i18n'd in `demo/shared/i18n.js` — **both** `en` and `fr`,
  plus the hint bar in `demo/editor/index.html` and the README keyboard
  table, whenever bindings change.
- Build artifacts (`dist-demo/`, `dist-test/`) are gitignored; a `git add -A`
  once committed one — check `git status` before staging.
- Releases: bump with `npm version`, date the CHANGELOG, tag `vX.Y.Z`,
  `npm publish` (2FA — only the maintainer can), **then
  `gh release create vX.Y.Z --notes-file <changelog section> --latest`** — a
  pushed tag does not create a GitHub release, and 1.0.0/1.1.0 shipped
  without one until someone noticed. The package ships `src/` only.
