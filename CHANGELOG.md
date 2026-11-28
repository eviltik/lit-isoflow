# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] — 2026-11-28

### Added

- **`pulse(connectorId, options?)` / `stopPulse(connectorId?)`** (#13). Sends
  a comet along a connector — a bright segment with a fading tail that leaves
  the first anchor, reaches the last one `durationMs` later (default 1400),
  and removes itself. Built for real-time viewers signalling a message
  travelling an edge: a request in flight, an agent streaming. `durationMs` is
  the time of the trip, whatever the connector's length and the zoom. Options:
  `color` (default: a light variant of the connector's own colour, which reads
  as light running inside the line on both themes), `glow` (a halo around the
  comet), `reverse` (last anchor to first — a reply), `repeat` (a steady
  stream, one per connector, until `stopPulse()`). Calls add up: a second
  pulse on a busy connector travels behind the first, each finishing its own
  trip.

  Deliberately **runtime, not model**: it fires no `model-updated`, adds no
  undo entry, and the headless renderer ignores it, because a pulse is an
  interaction, not a document (an export is static). The animation is pure
  CSS — one dash per layer, its `stroke-dashoffset` swept once over the path —
  with no per-frame JS and no filter (the halo is stacked translucent strokes;
  a `drop-shadow` would be recomputed every frame). Under
  `prefers-reduced-motion` nothing travels: the connector lights up and fades
  over the same duration.

  A first cut, never released, scrolled a dashed pattern over the whole
  connector for `durationMs`. It did not read as a message: same colour as the
  line, no start and no arrival, a duration unrelated to the distance — a
  selection outline that flickered. The comet replaces it.

  Hosts driving frequent state changes should reach for the existing
  `updateConnector`/`updateItem` mutations rather than replacing the whole
  `model`: they patch in place, keep the camera (no re-fit), and only re-render
  what changed.

- **Pulse demo** (`demo/pulse/`): request and reply, fan-out, live traffic and
  a steady stream on a small request path, with the duration, colour, glow and
  direction to play with. Until now nothing in the demos called `pulse()`.

### Changed

- **zod 3 → zod 4** (`^4.6.6`, #17). zod 3 is flagged by
  [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) and
  has no fixed release, so every project depending on lit-isoflow carried a
  high-severity audit finding it could not clear. The model format does not
  change: a model valid before is valid now, and the other way round, with one
  exception — a coordinate of `Infinity` was accepted and is now rejected.

  What a host can notice:
  - The exported `modelSchema` is a zod 4 schema. Code composing it with its
    own zod 3 schemas has to move to zod 4 too.
  - `model-error` carries zod 4 issues: messages are worded differently
    (`Invalid input: expected string, received number` for `Expected string,
received number`), some codes are renamed (`invalid_string` →
    `invalid_format`, `invalid_enum_value` → `invalid_value`) and most issues
    no longer have a `received` field. `path` and `message` are still there,
    which is all the component itself reads.
  - The bundle grows by about 35 kB minified (13 kB gzipped): roughly 200 kB
    in all.

  Moving to zod 4 clears the audit finding; it does not by itself close the
  hole, which is what the size limit below is for.

- **A model is limited to 50 000 elements** (`MAX_MODEL_ELEMENTS`, #17) —
  **breaking**: a larger model was accepted and is now refused. The limit
  counts what the views place — nodes, connectors, zones and text boxes, every
  view added up — and applies as well to each supporting list (`items`,
  `icons`, `colors`, `views`). Connector anchors are bounded across the model
  at four per connector on average (200 000). 50 000 is five times what the
  component can usefully show at once; the stress demo now clamps its request
  to it.

  This is the actual fix for the advisory above. Validation yields one issue
  per invalid element with no cap, and zod only cuts that short for arrays
  declared with a `.max()` — the schema declared none. A million junk items
  produced a million issues (measured: ~500 MB of heap), eight million took
  the process down. It matters wherever models from an untrusted source are
  validated, a server rendering them with `lit-isoflow/render` first of all.
  Now a model above the limit is refused on its length, before any of its
  elements is read: one issue, under a millisecond, whatever it holds.

  Two things come with it, both about models _within_ the limit that are wrong
  everywhere:
  - **A list stops reporting after 100 issues** and says how many entries it
    left unchecked. 50 000 junk nodes are several issues each; nobody reads
    them, and past ~125 000 issues carried by one nested element zod 4 throws
    a `RangeError` instead of returning an error. The worst model the schema
    still accepts to look at now costs 428 issues and 8 ms (it was 400 000
    issues and 256 MB with the limit alone). The first issues, their `path`
    and their `message` are unchanged.
  - **The component paints the first five issues** and counts the rest
    (`… +96`). `model-error` still carries the whole error.

  Validating a valid model returns what it returned. It costs a little more,
  since elements are now validated one at a time: 10 000 nodes and as many
  connectors take 7 ms, from 2 — against the hundreds of milliseconds of the
  render that follows.

### Fixed

- **The scene no longer pans by itself after a native HTML5 drag over it**
  (#11). The mouse listeners live on `window`; during a native drag & drop
  (e.g. dragging a dockview tab across an embedded readonly viewer) the browser
  swallows mouse events, so a `mousedown` seen before the drag never gets its
  matching `mouseup`. `_mouse.mousedown` stayed armed and every later
  `mousemove` read as an ongoing pan, following the cursor with no button
  held until the next click. Guard: a `mousemove` carrying `buttons === 0`
  while a mousedown is still armed is treated as the missing `mouseup` and
  disarms the state. This also covers a `mouseup` released outside the window,
  the same class of lost-event bug.

### Performance

- **Zooming a large diagram no longer lags** (#19). Zooming with every node on
  screen, measured as a burst of twelve wheel steps in headless Chrome:

  | Nodes on screen | Before  | After  |
  | --------------- | ------- | ------ |
  | 2 000           | 27 fps  | 61 fps |
  | 5 000           | 17 fps  | 57 fps |
  | 10 000          | 4 fps   | 24 fps |
  | 1 000, labelled | 26 fps  | 60 fps |
  | 5 000, labelled | 2.7 fps | 27 fps |

  A single zoom step at 5 000 nodes took 155–215 ms to reach the screen; it
  takes 10–48 ms. Three causes, by weight:
  - Every node on screen looked up its model item and its icon with a linear
    search, on every render: a cost of (nodes on screen × nodes in the model),
    three quarters of the script time. They are now read from id indexes,
    rebuilt at most once per frame after a mutation.
  - The 0.25 s zoom transition made the browser lift each scene layer into a
    layer of its own and lay it out again at every step. It is free on a light
    scene and ruinous on a heavy one, so **zoom and `fit()` now jump instead of
    gliding when more than about 1 000 pieces are on screen** (nodes, their
    labels, connectors). Below that, nothing changes. A jump that follows the
    wheel beats a glide that lags behind it.
  - Each icon and each node label carried a CSS `transform` just to centre
    itself, which is one more thing for the browser to track per node. Icons
    have a fixed width and labels sit in a centring slot, so both are now
    placed by layout. The picture is the same to within sub-pixel
    anti-aliasing on the outlines.

  Panning and live mutation gain from the indexes too: with 5 000 nodes all on
  screen, the stress demo's own figures go from 8 to 17 fps and from 8 to
  22 fps. What remains is the browser painting thousands of DOM subtrees;
  level-of-detail rendering is still the answer to that, and still not here.

## [1.1.0] — 2026-07-16

### Fixed

- **An element buried under another can now be reached** (#3). Clicking the
  selected element again descends the tile's stack — icon, then each connector
  crossing the tile, then the zone below, wrapping at the bottom. Dragging
  never advances the cycle: pressing a tile whose stack contains the current
  selection grabs the selection, so once the zone is reached, dragging moves
  the zone even though an icon sits on top. No cycle state to reset — the
  depth is wherever the previous selection sits in the clicked tile's stack.
- **Labels can no longer hide behind icons** (#2). Two causes, one per label
  kind: connector labels were painted before the nodes layer, and node labels
  lived inside the node layer where the isometric painter's order let a
  foreground icon cover the label of a node behind. All labels — node and
  connector — now paint in their own layer above every icon, in both the
  component and the headless SVG renderer, so an exported PDF matches the
  editor. Side effect, assumed: a leader line's dotted foot now paints over
  its icon instead of being covered by it.

### Changed

- **The selection band is a screen-aligned rectangle** (#7), not the isometric
  parallelogram: it is what every tool trains the hand to expect. Capture
  follows the eye — an element is selected when it falls inside the rectangle
  on screen (nodes and text boxes by their projected tile centre, a zone when
  its four projected corners are all inside).

### Added

- **Additive selection with Shift** (#5). Shift+click adds an element to the
  selection, or removes it when already there — the toggle is what lets a
  selection be corrected instead of rebuilt. Shift+rubber-band merges the
  band's capture into the existing selection instead of replacing it, and a
  single-click selection is promoted to a group so it can grow. Works whatever
  built the current selection.

### Changed

- **Transient pan moves from Shift to Ctrl** (Space unchanged). Shift is the
  universal add-to-selection modifier and cannot double as pan.

- **Rubber-band selection** (#1). Dragging on empty canvas with the cursor tool
  draws a selection band, in tile space — the projected parallelogram you see is
  exactly what is captured. Nodes and text boxes are caught by their anchor
  tile; a zone only when fully contained (half-crossed is brushed against, not
  aimed at). Dragging any member then moves the whole set, as one undo gesture;
  a plain click on a member collapses the group to that single element; Escape
  clears; Delete removes every member. New API: `getSelectedItems()` and the
  `selection-changed` event. Connectors anchored to captured nodes follow them
  by construction.

## [1.0.0] — 2026-07-13

First release on npm. The API is unchanged in shape since 0.1.0 — it has been
proven by two real integrations — and is now documented well enough to commit to:
see the [integration guide](docs/integration.md).

### Added

- **Light / dark theme.** New `theme` property: `light`, `dark`, or `auto`
  (default, follows the OS and repaints when it changes). The theme repaints the
  chrome only — background, grid, label boxes, leader lines, connector halos.
  Node, connector and zone colours come from `model.colors`: they belong to the
  diagram, not the interface. The headless renderer takes a `theme` option too,
  and defaults to `light`, because an export is a document and must not depend on
  the machine that generated it.
- **`createRectangle({ from, to, color?, id? })` / `deleteRectangle(id)`.** Zones
  could previously only be drawn with the mouse, which left a host no way to
  place one programmatically (importing, templating, generating).
- **Integration guide** ([docs/integration.md](docs/integration.md)): bundling,
  icon packs, saving, theming, and rendering diagrams into PDFs and Word files.
- **Stress demo**: generates up to 10 000 nodes and reports first render, DOM
  size and frame rate. The demo page is now an index over two demos.

### Changed

- **Zoom floor lowered from 0.2 to 0.01.** `fit()` could not frame a large
  diagram: 10 000 nodes need about 0.05 and stayed clipped at 0.2.
- **`backgroundColor` now overrides the theme's background** instead of forcing a
  light one. Unset (the default), the background follows the theme. If you
  relied on the previous `#f6faff` default, set it explicitly.

### Performance

Interaction is now **independent of model size**. At the working zoom, 1 000 and
10 000 nodes both hold ~60 fps while panning and under live mutation (~3 000 icon
swaps per second); it used to be 20 fps and 17 fps respectively, degrading as the
model grew.

- Off-screen nodes are no longer mounted.
- A node's template is rebuilt only when that node changed — its rendering
  depends on exactly four things (view item, model item, resolved icon, theme),
  and mutations replace those objects rather than editing them in place, so
  identity is a sound change signal.

The remaining limit, stated plainly: zooming out to fit a huge diagram puts every
node on screen, so every node is mounted, and reconciling 10 000 live DOM subtrees
costs ~120 ms per frame — around 2 fps. Level-of-detail rendering is the answer to
that, and it is not in this release.

### Fixed

- Selecting an icon that the model did not already carry left the node with no
  icon at all. The editor is now handed the full catalogue, with the model's own
  icons taking priority.
- `fit()` measured the tile bounding box, which overestimates by roughly 3×, and
  left diagrams tiny; it now measures what is actually painted.

## [0.1.0] — 2026-07-13

First public release: a React-free port of
[Isoflow](https://github.com/markmanx/isoflow) / FossFLOW as a Lit web component.

### Added

**Viewer**

- `<lit-isoflow>` renders Isoflow/FossFLOW-compatible JSON models: isometric grid,
  nodes (isometric & flat icons), connectors (A\* routing, solid/dashed/dotted,
  direction arrows, labels), rectangles, text boxes, node labels
- Pan, zoom (`zoomIn()` / `zoomOut()`), `fit()` / `fit-to-view`
- Three modes via `editor-mode`: `EXPLORABLE_READONLY` (default), `EDITABLE`,
  `NON_INTERACTIVE`

**Editor** (`editor-mode="EDITABLE"`)

- Tools via `setTool()`: select, pan, place icon, connector, rectangle, text box
- Select & drag items, connectors re-route live
- Draw connectors anchored to items or tiles; re-anchor or bend them by dragging
  their anchors and path
- Draw and resize rectangles with transform anchors
- Gesture-level undo/redo (`undo()` / `redo()`, Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z)
- Transient pan while holding Shift or Space
- Delete the selection (Delete key or `deleteSelection()`)
- Property API for host-provided panels: `getSelectedItem()`, `updateItem()`,
  `updateViewItem()`, `updateConnector()`, `updateRectangle()`, `updateTextBox()`
- Events: `diagram-ready`, `zoom-changed`, `model-error`, `item-selected`,
  `model-updated`, `tool-changed`, `history-changed`

**Export**

- `exportPng()` — dependency-free PNG rendering (off-screen clone → SVG
  `foreignObject` → canvas), cropped tightly to the rendered content, with
  transparent-background support
- `getModel()` — JSON snapshot, interchangeable with Isoflow/FossFLOW

**Demo**

- Full editor UI (floating toolbar, property panel, searchable icon gallery over
  all five `@isoflow/isopacks`, Editor/Viewer switch, PNG & JSON export)

### Deviations from upstream Isoflow

- No React, MUI, zustand, immer, gsap or chroma-js: Lit templates, pure-function
  scene derivation, CSS transitions, HSL colour variants
- Selected-connector anchors render above the nodes layer and take hit-test
  priority, so endpoints sitting on a node can be grabbed and re-anchored
- Gesture-level undo/redo (absent upstream)
- PNG export without `dom-to-image`
- Invalid connectors are skipped rather than deleted from the model
- The Lasso mode is not ported (it is commented out upstream)
