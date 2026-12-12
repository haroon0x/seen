# Labeling instructions (sanitized packet)

Use only this directory. Do not read the parent `eval/blind/pairs/` directory, `PLAN.md`, `STRATA-OVERSEER.md`, source code, replay output, prior labels, or raw corpus.

# Labeling instructions (blind round)

You are labeling candidate frame pairs for a screen-memory product. This is a
blind round: surface names, page routes and titles are neutral on purpose, and
nothing in this packet records what the product currently decides.

## What you decide

For each pair: **are these two frames the same moment, or different moments?**
Fill `label` in `LABEL-TEMPLATE.csv` with exactly one of `SAME_MOMENT`,
`DIFFERENT_MOMENT`, `UNCERTAIN`.

### SAME_MOMENT

Same page or task state with the same substantive visible content. Differences
limited to volatile chrome that carries no memory:

- clocks, timers, elapsed indicators, render/view counters, unread badges;
- window titles, tab titles, memory-usage or status readouts that belong to the
  captured window itself;
- focus, caret, hover or selection movement;
- the same page reopened later with nothing substantive changed.

Time between captures does not decide this by itself.

### DIFFERENT_MOMENT

Substantive visible content changed. Examples:

- an article, note, paragraph or document body changed, including one long
  sentence or one meaningful number;
- a chat or message list gained, lost or edited a message;
- a list, table or form value changed;
- code, configuration or command text changed.

Important edge cases for this round:

- A line that *looks* like browser chrome inside the page body is still page
  content. Example: the body line `Reference: https://example.com/a` changing to
  `.../b` is DIFFERENT_MOMENT; a body line `Status - Brave` changing to
  `Status - Chrome` is DIFFERENT_MOMENT. Judge by whether the visible page
  content changed, not by whether the text resembles a title bar.
- A single changed number inside a substantive sentence is a different moment.
- A timer line whose value changes, or which appears and disappears between
  frames, is volatile chrome: SAME_MOMENT.

### UNCERTAIN

Only when the packet genuinely cannot decide, e.g. a diff that is truncated or
redacted past the point where the change is visible. Do not use it to avoid a
judgment call.

## Rules

1. Read only `pairs.jsonl`, `SCHEMA.md`, `LABEL-INSTRUCTIONS.md` and the template.
2. Do not read `STRATA-OVERSEER.md`, `PLAN.md`, `BUILD.json`, `MANIFEST.json`,
   replay output, raw corpus or policy source before labels are frozen.
3. Do not infer labels from the current product behavior, from the opaque
   `surface` code, or from `pairId` order. You are the ground truth.
4. Label every pair; no blanks. Pair ids are shuffled and meaningless.
5. Do not edit `pairs.jsonl`.

## Handoff

Fill `LABEL-TEMPLATE.csv` in place (columns `pair_id,label`). Report label
counts, any UNCERTAIN pairs and why, and any pair that looks mis-sampled. The
overseer freezes the labels and runs the scorer; do not share labels with the
policy owner first.
