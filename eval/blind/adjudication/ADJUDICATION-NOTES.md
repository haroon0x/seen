# Adjudication notes: raw UIA provenance (task-7, Phase 3d)

Independent adjudication of the 21 disputed title-stamp pairs. Inputs read:
`pairs.jsonl`, `raw-nodes.jsonl`, `LABEL-TEMPLATE.csv`, `INSTRUCTIONS.md` only.

## Decision rule applied

Chrome: top-level `Window` or `Pane` name, a `Document` control's `name`/`value`
pair, or a window-title / memory / status readout. Content: page body text nodes,
list items, form fields and other in-page controls. `SAME_MOMENT` when every
changed line is chrome, `DIFFERENT_MOMENT` when any changed line is page content,
`UNCERTAIN` only when raw nodes cannot establish provenance.

## Method and provenance facts

1. `raw-nodes.jsonl` contains full UIA trees for 7 frames (`raw-...-0001` through
   `raw-...-0007`), 41 nodes each, with identical tree structure: the same node
   index has the same `controlType` and `depth` in every frame.
2. I rebuilt each frame's flattened line list from its raw nodes: walk the tree in
   order, emit every non-empty `name` (or `name: value` when a `value` exists),
   collapsing duplicate identical lines. This reproduces every frame's recorded
   `lineCount` (19, or 20 for frame `-0006`) and its recorded `contentLength`
   exactly (546 / 549 / 593 characters), so the line-to-node mapping is exact.
3. Every line in `content.diff` equals the reconstructed line at that index on the
   A and B side. The only normalization: the flattened ``"<document name>: <url>"``
   line shows `http://eval.local/ledger-a` while the raw `Document` node value is
   `http://s01.seen.eval.localhost:7799/ledger-a`. The accessible name matches the
   node name exactly and both values address `/ledger-a`, so this is the
   `Document` control's accessible name plus value (chrome), not a body header.
4. Frame-level `windowTitle` metadata is stale for frame `-0001` (says rev 1 while
   its `Window` node and flattened line 0 say rev 2). Provenance is taken from the
   raw nodes; flattened lines match node names exactly, so no mapping relies on
   the frame-level metadata.
5. Node-by-node comparison of each pair: exactly 4 of 41 nodes differ in every
   pair, always the same four: node[0] `Window` depth 0, node[2] `Pane` depth 1,
   node[25] `Document` depth 7, node[35] `TabItem` depth 8. All four are chrome
   under the decision rule. The three page-body `Text` nodes, nodes [26], [27]
   and [28] at depth 8, are byte-identical in every pair. No list item, form
   field, or other in-page content control differs in any pair.
6. Six pairs flatten to 20 vs 19 lines (p0059, p0096, p0170, p0218, p0227,
   p0278). Only frame `-0006` has different `Window` and `Pane` names (rev 14 vs
   rev 15), so the duplicate-line collapse keeps both and that frame yields 20
   lines. `changedLineCount` for those pairs is the positional mismatch count
   (20 in every one of the six); the shifted body-text lines are an alignment artifact of the one
   inserted chrome line, not content edits. `content.diff` lists the first 6 of
   those mismatches for each pair.

## Per-pair provenance and labels

### p0059 — SAME_MOMENT

Frame A `raw-20261127T112822Z-5960-0006` (20 flattened lines); frame B `raw-20261127T112824Z-5960-0007` (19 flattened lines).

`content.diff` lists 6 of the 20 positional line mismatches (the frames flatten to 20 vs 19 lines, so one inserted chrome line shifts the rest):

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 14 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 17 - Google Chrome" = chrome (window title).
- line 1: A -> Pane depth 1 name="Workspace Ledger A · rev 15 - Google Chrome" = chrome (second window-title stamp, top-level Pane name); B -> Button depth 5 name="Minimize" = chrome (Chrome shell control button).
- line 2: A -> Button depth 5 name="Minimize" = chrome (Chrome shell control button); B -> Button depth 5 name="Maximize" = chrome (Chrome shell control button).
- line 3: A -> Button depth 5 name="Maximize" = chrome (Chrome shell control button); B -> Button depth 5 name="Close" = chrome (Chrome shell control button).
- line 4: A -> Button depth 5 name="Close" = chrome (Chrome shell control button); B -> Button depth 7 name="Back" = chrome (Chrome shell control button).
- line 5: A -> Button depth 7 name="Back" = chrome (Chrome shell control button); B -> Button depth 7 name="Forward" = chrome (Chrome shell control button).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.
- Full provenance check for this shifted pair: only frame 0006 flattens to 20 lines, because its `Window` name and depth-1 `Pane` name differ (rev 14 vs rev 15) and the duplicate-line collapse keeps both. Node by node only 4 of 41 nodes differ between the two frames (Window depth 0, Pane depth 1, Document depth 7, TabItem depth 8), all chrome. The three body `Text` nodes at depth 8 are byte-identical, so no page-content line changed; the body-line mismatches in the positional alignment are insertion artifacts, not content edits.

### p0076 — SAME_MOMENT

Frame A `raw-20261127T112812Z-5960-0002` (19 flattened lines); frame B `raw-20261127T112819Z-5960-0005` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 5 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 12 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 5", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 12", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 5 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 12 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0096 — SAME_MOMENT

Frame A `raw-20261127T112817Z-5960-0004` (19 flattened lines); frame B `raw-20261127T112822Z-5960-0006` (20 flattened lines).

`content.diff` lists 6 of the 20 positional line mismatches (the frames flatten to 19 vs 20 lines, so one inserted chrome line shifts the rest):

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 10 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 14 - Google Chrome" = chrome (window title).
- line 1: A -> Button depth 5 name="Minimize" = chrome (Chrome shell control button); B -> Pane depth 1 name="Workspace Ledger A · rev 15 - Google Chrome" = chrome (second window-title stamp, top-level Pane name).
- line 2: A -> Button depth 5 name="Maximize" = chrome (Chrome shell control button); B -> Button depth 5 name="Minimize" = chrome (Chrome shell control button).
- line 3: A -> Button depth 5 name="Close" = chrome (Chrome shell control button); B -> Button depth 5 name="Maximize" = chrome (Chrome shell control button).
- line 4: A -> Button depth 7 name="Back" = chrome (Chrome shell control button); B -> Button depth 5 name="Close" = chrome (Chrome shell control button).
- line 5: A -> Button depth 7 name="Forward" = chrome (Chrome shell control button); B -> Button depth 7 name="Back" = chrome (Chrome shell control button).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.
- Full provenance check for this shifted pair: only frame 0006 flattens to 20 lines, because its `Window` name and depth-1 `Pane` name differ (rev 14 vs rev 15) and the duplicate-line collapse keeps both. Node by node only 4 of 41 nodes differ between the two frames (Window depth 0, Pane depth 1, Document depth 7, TabItem depth 8), all chrome. The three body `Text` nodes at depth 8 are byte-identical, so no page-content line changed; the body-line mismatches in the positional alignment are insertion artifacts, not content edits.

### p0108 — SAME_MOMENT

Frame A `raw-20261127T112814Z-5960-0003` (19 flattened lines); frame B `raw-20261127T112819Z-5960-0005` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 7 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 12 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 8", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 12", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 8 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 12 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0112 — SAME_MOMENT

Frame A `raw-20261127T112817Z-5960-0004` (19 flattened lines); frame B `raw-20261127T112819Z-5960-0005` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 10 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 12 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 10", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 12", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 10 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 12 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0113 — SAME_MOMENT

Frame A `raw-20261127T112812Z-5960-0002` (19 flattened lines); frame B `raw-20261127T112814Z-5960-0003` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 5 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 7 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 5", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 8", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 5 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 8 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0119 — SAME_MOMENT

Frame A `raw-20261127T112812Z-5960-0002` (19 flattened lines); frame B `raw-20261127T112824Z-5960-0007` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 5 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 17 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 5", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 17", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 5 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 17 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0170 — SAME_MOMENT

Frame A `raw-20261127T112812Z-5960-0002` (19 flattened lines); frame B `raw-20261127T112822Z-5960-0006` (20 flattened lines).

`content.diff` lists 6 of the 20 positional line mismatches (the frames flatten to 19 vs 20 lines, so one inserted chrome line shifts the rest):

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 5 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 14 - Google Chrome" = chrome (window title).
- line 1: A -> Button depth 5 name="Minimize" = chrome (Chrome shell control button); B -> Pane depth 1 name="Workspace Ledger A · rev 15 - Google Chrome" = chrome (second window-title stamp, top-level Pane name).
- line 2: A -> Button depth 5 name="Maximize" = chrome (Chrome shell control button); B -> Button depth 5 name="Minimize" = chrome (Chrome shell control button).
- line 3: A -> Button depth 5 name="Close" = chrome (Chrome shell control button); B -> Button depth 5 name="Maximize" = chrome (Chrome shell control button).
- line 4: A -> Button depth 7 name="Back" = chrome (Chrome shell control button); B -> Button depth 5 name="Close" = chrome (Chrome shell control button).
- line 5: A -> Button depth 7 name="Forward" = chrome (Chrome shell control button); B -> Button depth 7 name="Back" = chrome (Chrome shell control button).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.
- Full provenance check for this shifted pair: only frame 0006 flattens to 20 lines, because its `Window` name and depth-1 `Pane` name differ (rev 14 vs rev 15) and the duplicate-line collapse keeps both. Node by node only 4 of 41 nodes differ between the two frames (Window depth 0, Pane depth 1, Document depth 7, TabItem depth 8), all chrome. The three body `Text` nodes at depth 8 are byte-identical, so no page-content line changed; the body-line mismatches in the positional alignment are insertion artifacts, not content edits.

### p0193 — SAME_MOMENT

Frame A `raw-20261127T112809Z-5960-0001` (19 flattened lines); frame B `raw-20261127T112824Z-5960-0007` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 2 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 17 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 2", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 17", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 3 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 17 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0194 — SAME_MOMENT

Frame A `raw-20261127T112814Z-5960-0003` (19 flattened lines); frame B `raw-20261127T112817Z-5960-0004` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 7 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 10 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 8", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 10", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 8 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 10 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0213 — SAME_MOMENT

Frame A `raw-20261127T112809Z-5960-0001` (19 flattened lines); frame B `raw-20261127T112812Z-5960-0002` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 2 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 5 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 2", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 5", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 3 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 5 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0218 — SAME_MOMENT

Frame A `raw-20261127T112819Z-5960-0005` (19 flattened lines); frame B `raw-20261127T112822Z-5960-0006` (20 flattened lines).

`content.diff` lists 6 of the 20 positional line mismatches (the frames flatten to 19 vs 20 lines, so one inserted chrome line shifts the rest):

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 12 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 14 - Google Chrome" = chrome (window title).
- line 1: A -> Button depth 5 name="Minimize" = chrome (Chrome shell control button); B -> Pane depth 1 name="Workspace Ledger A · rev 15 - Google Chrome" = chrome (second window-title stamp, top-level Pane name).
- line 2: A -> Button depth 5 name="Maximize" = chrome (Chrome shell control button); B -> Button depth 5 name="Minimize" = chrome (Chrome shell control button).
- line 3: A -> Button depth 5 name="Close" = chrome (Chrome shell control button); B -> Button depth 5 name="Maximize" = chrome (Chrome shell control button).
- line 4: A -> Button depth 7 name="Back" = chrome (Chrome shell control button); B -> Button depth 5 name="Close" = chrome (Chrome shell control button).
- line 5: A -> Button depth 7 name="Forward" = chrome (Chrome shell control button); B -> Button depth 7 name="Back" = chrome (Chrome shell control button).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.
- Full provenance check for this shifted pair: only frame 0006 flattens to 20 lines, because its `Window` name and depth-1 `Pane` name differ (rev 14 vs rev 15) and the duplicate-line collapse keeps both. Node by node only 4 of 41 nodes differ between the two frames (Window depth 0, Pane depth 1, Document depth 7, TabItem depth 8), all chrome. The three body `Text` nodes at depth 8 are byte-identical, so no page-content line changed; the body-line mismatches in the positional alignment are insertion artifacts, not content edits.

### p0227 — SAME_MOMENT

Frame A `raw-20261127T112814Z-5960-0003` (19 flattened lines); frame B `raw-20261127T112822Z-5960-0006` (20 flattened lines).

`content.diff` lists 6 of the 20 positional line mismatches (the frames flatten to 19 vs 20 lines, so one inserted chrome line shifts the rest):

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 7 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 14 - Google Chrome" = chrome (window title).
- line 1: A -> Button depth 5 name="Minimize" = chrome (Chrome shell control button); B -> Pane depth 1 name="Workspace Ledger A · rev 15 - Google Chrome" = chrome (second window-title stamp, top-level Pane name).
- line 2: A -> Button depth 5 name="Maximize" = chrome (Chrome shell control button); B -> Button depth 5 name="Minimize" = chrome (Chrome shell control button).
- line 3: A -> Button depth 5 name="Close" = chrome (Chrome shell control button); B -> Button depth 5 name="Maximize" = chrome (Chrome shell control button).
- line 4: A -> Button depth 7 name="Back" = chrome (Chrome shell control button); B -> Button depth 5 name="Close" = chrome (Chrome shell control button).
- line 5: A -> Button depth 7 name="Forward" = chrome (Chrome shell control button); B -> Button depth 7 name="Back" = chrome (Chrome shell control button).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.
- Full provenance check for this shifted pair: only frame 0006 flattens to 20 lines, because its `Window` name and depth-1 `Pane` name differ (rev 14 vs rev 15) and the duplicate-line collapse keeps both. Node by node only 4 of 41 nodes differ between the two frames (Window depth 0, Pane depth 1, Document depth 7, TabItem depth 8), all chrome. The three body `Text` nodes at depth 8 are byte-identical, so no page-content line changed; the body-line mismatches in the positional alignment are insertion artifacts, not content edits.

### p0240 — SAME_MOMENT

Frame A `raw-20261127T112812Z-5960-0002` (19 flattened lines); frame B `raw-20261127T112817Z-5960-0004` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 5 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 10 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 5", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 10", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 5 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 10 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0241 — SAME_MOMENT

Frame A `raw-20261127T112809Z-5960-0001` (19 flattened lines); frame B `raw-20261127T112817Z-5960-0004` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 2 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 10 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 2", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 10", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 3 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 10 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0261 — SAME_MOMENT

Frame A `raw-20261127T112809Z-5960-0001` (19 flattened lines); frame B `raw-20261127T112814Z-5960-0003` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 2 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 7 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 2", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 8", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 3 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 8 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0263 — SAME_MOMENT

Frame A `raw-20261127T112814Z-5960-0003` (19 flattened lines); frame B `raw-20261127T112824Z-5960-0007` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 7 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 17 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 8", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 17", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 8 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 17 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0276 — SAME_MOMENT

Frame A `raw-20261127T112819Z-5960-0005` (19 flattened lines); frame B `raw-20261127T112824Z-5960-0007` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 12 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 17 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 12", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 17", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 12 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 17 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0278 — SAME_MOMENT

Frame A `raw-20261127T112809Z-5960-0001` (19 flattened lines); frame B `raw-20261127T112822Z-5960-0006` (20 flattened lines).

`content.diff` lists 6 of the 20 positional line mismatches (the frames flatten to 19 vs 20 lines, so one inserted chrome line shifts the rest):

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 2 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 14 - Google Chrome" = chrome (window title).
- line 1: A -> Button depth 5 name="Minimize" = chrome (Chrome shell control button); B -> Pane depth 1 name="Workspace Ledger A · rev 15 - Google Chrome" = chrome (second window-title stamp, top-level Pane name).
- line 2: A -> Button depth 5 name="Maximize" = chrome (Chrome shell control button); B -> Button depth 5 name="Minimize" = chrome (Chrome shell control button).
- line 3: A -> Button depth 5 name="Close" = chrome (Chrome shell control button); B -> Button depth 5 name="Maximize" = chrome (Chrome shell control button).
- line 4: A -> Button depth 7 name="Back" = chrome (Chrome shell control button); B -> Button depth 5 name="Close" = chrome (Chrome shell control button).
- line 5: A -> Button depth 7 name="Forward" = chrome (Chrome shell control button); B -> Button depth 7 name="Back" = chrome (Chrome shell control button).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.
- Full provenance check for this shifted pair: only frame 0006 flattens to 20 lines, because its `Window` name and depth-1 `Pane` name differ (rev 14 vs rev 15) and the duplicate-line collapse keeps both. Node by node only 4 of 41 nodes differ between the two frames (Window depth 0, Pane depth 1, Document depth 7, TabItem depth 8), all chrome. The three body `Text` nodes at depth 8 are byte-identical, so no page-content line changed; the body-line mismatches in the positional alignment are insertion artifacts, not content edits.

### p0282 — SAME_MOMENT

Frame A `raw-20261127T112817Z-5960-0004` (19 flattened lines); frame B `raw-20261127T112824Z-5960-0007` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 10 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 17 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 10", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 17", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 10 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 17 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

### p0296 — SAME_MOMENT

Frame A `raw-20261127T112809Z-5960-0001` (19 flattened lines); frame B `raw-20261127T112819Z-5960-0005` (19 flattened lines).

Changed lines in `content.diff`:

- line 0: A -> Window depth 0 name="Workspace Ledger A · rev 2 - Google Chrome" = chrome (window title); B -> Window depth 0 name="Workspace Ledger A · rev 12 - Google Chrome" = chrome (window title).
- line 12: A -> Document depth 7 name="Workspace Ledger A · rev 2", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header); B -> Document depth 7 name="Workspace Ledger A · rev 12", value="http://s01.seen.eval.localhost:7799/ledger-a" = chrome (Chromium Document accessible name + value, not a body header).
- line 17: A -> TabItem depth 8 name="Workspace Ledger A · rev 3 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout); B -> TabItem depth 8 name="Workspace Ledger A · rev 12 - Memory usage - 17.0 MB" = chrome (Chrome tab-strip item name, memory/status readout).

- Resulting label: **SAME_MOMENT**. Every changed line, on both sides, is a browser-chrome control.

## Label summary

| label | count | pairs |
|---|---|---|
| SAME_MOMENT | 21 | p0059, p0076, p0096, p0108, p0112, p0113, p0119, p0170, p0193, p0194, p0213, p0218, p0227, p0240, p0241, p0261, p0263, p0276, p0278, p0282, p0296 |
| DIFFERENT_MOMENT | 0 | none |
| UNCERTAIN | 0 | none |

No changed line in any pair maps to a page-body control. Every changed value is a
window title stamp (`Window` depth 0, `Pane` depth 1), the `Document` control's
accessible name/value (depth 7), or the tab-strip memory readout (`TabItem` depth
8); the remaining `content.diff` entries are chrome shell buttons shifted by the
inserted title line.

## Validation

- 21 pair ids in `LABEL-TEMPLATE.csv`, exactly matching `pairs.jsonl` order and the
  template order.
- Header `pair_id,label`; 21 data rows; labels only from
  {SAME_MOMENT, DIFFERENT_MOMENT, UNCERTAIN}.
- Every `content.diff` line on both sides maps to a raw node (exact match, except
  the noted Document URL canonicalization, where the accessible name matches).
- No UNCERTAIN or unresolved pair; no packet input file modified; only the two
  required outputs written.

