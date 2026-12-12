# Phase 2 label notes — Koi capture-identity pair packet

Author: independent labeler (owner of shared task `task-2`).
Scope: 450 pairs, `p0001`..`p0450`, from `eval/pairs/pairs.jsonl`.

Inputs read: `eval/pairs/pairs.jsonl`, `eval/pairs/SCHEMA.md`,
`eval/pairs/LABEL-INSTRUCTIONS.md`, `eval/pairs/LABEL-TEMPLATE.csv`, shared task `task-2`.

Deliberately not read before labels froze: `eval/pairs/STRATA.md`,
`eval/ACCEPTANCE.md`, `eval/thresholds.json`, `docs/EVAL-PLAN.md`, replay output,
raw corpus, and all product source (`src/`, dedupe/ingest/boilerplate/redact
included). No product-behavior inference was used. The stratum code was not
decoded; pair order was not used.

## Deliverables

| File | Purpose |
| --- | --- |
| `eval/pairs/LABEL-TEMPLATE.csv` | filled in place, exactly `pair_id,label`, 450 data rows — this is what the scorer reads |
| `eval/pairs/labels.jsonl` | audit-only: 450 lines of `pairId`, `label`, `confidence` (1–5), short `reason` |
| `eval/pairs/LABEL-NOTES.md` | this file |

No packet, thresholds, docs, or source files were edited. Nothing was committed,
pushed, published, or shared with the policy owner.

## Counts

| label | pairs | share |
| --- | ---: | ---: |
| `SAME_MOMENT` | 382 | 84.9% |
| `DIFFERENT_MOMENT` | 68 | 15.1% |
| `UNCERTAIN` | 0 | 0.0% |
| total | 450 | 100% |

Per surface (45 pairs each; route name from `pageHint`):

| surface | app \| domain | SAME | DIFF | basis |
| --- | --- | ---: | ---: | --- |
| long | chrome \| long.koi... | 45 | 0 | content byte-identical in all 45 pairs (16118 chars, 53 lines) |
| short | msedge \| short.koi... | 45 | 0 | content byte-identical (628 chars, 26 lines) |
| nested | brave \| nested.koi... | 45 | 0 | content byte-identical (788 chars, 45 lines) |
| focus | chrome \| focus.koi... | 45 | 0 | content byte-identical; 36 pairs differ only in the focused control |
| title | chrome \| title.koi... | 45 | 0 | exactly 3 diff lines, all window-title / tab-title / memory-readout chrome |
| counter | chrome \| counter.koi... | 45 | 0 | exactly 1 diff line, the `N views` numeric counter |
| timer | chrome \| timer.koi... | 45 | 0 | 1 diff line timer readout (36 pairs), or timer line present/absent + pure line shift (9 pairs) |
| timer-revisit | chrome \| timer-revisit.koi... | 45 | 0 | timer readout and/or memory-usage readout only; 24 are cross-visit reopenings |
| article | chrome \| article.koi... | 21 | 24 | 24 pairs swap one article-body paragraph line; 21 byte-identical |
| chat | chrome \| chat.koi... | 1 | 44 | 44 pairs append chat messages; 1 byte-identical |

Totals: SAME 382 = 8×45 + 21 + 1; DIFFERENT 68 = 24 + 44.

`labels.jsonl` confidence is 5 for byte-identical pairs and message appends, 4 for
the chrome classes, the article paragraph swap (truncated-line caveat), and
cross-visit reopenings.

## Rules applied

- `SAME_MOMENT` only when the only changed lines are the volatile chrome the
  instructions name: window/tab titles, memory or status readouts, timer/elapsed
  counters, numeric view counters, focus/caret movement, and identical-content
  revisits.
- `DIFFERENT_MOMENT` when document/paragraph/message body content changed, even
  when the change is short: the article paragraph swap (24 pairs) and appended
  chat messages (44 pairs).
- Every non-equal pair's diff lines were read pair by pair (all 248). The 202
  content-equal pairs were classified from the packet's byte-identity field plus
  integrity checks (see below). No keyword rule, heuristic, stratum shortcut, or
  pair-order shortcut assigned any label.

## `UNCERTAIN`: 0 — why none

`UNCERTAIN` is reserved for packets that hide the changed content through
redaction or truncation. Nothing in this packet met that bar:

- No redaction: 0 `[REDACTED:*]` and 0 `[PATH]` markers anywhere in the packet.
- The 24 article diffs are truncated at 160 chars on both sides, but the two
  paragraphs differ from their first characters (`The release checklist starts…`
  vs `The holdout replay begins…`), so the changed sentence is visible and the
  pair is judged `DIFFERENT_MOMENT`.
- The 17 chat diffs sampled 6 of 7–11 changed positions. The visible positions
  already show appended messages, and for all 44 chat pairs
  `changedLineCount == (frameB.lineCount − frameA.lineCount) + 3`, i.e. only
  message insertions plus the 3 browser-chrome lines shifting. No existing line
  is modified. `DIFFERENT_MOMENT` is therefore not hiding anything.
- Chrome-class diffs are complete (`len(diff) == changedLineCount`); no missing
  positions. Content-equal pairs have an empty diff and byte-identical content.

## Ambiguous cases / judgment calls a reviewer might dispute

1. **Title surface, 45 pairs** — the changed lines include the window-title line
   (`KoiEval Title 7 → 10`), the tab-title line and the memory-usage readout.
   Per `LABEL-INSTRUCTIONS` these are volatile chrome, so all 45 are
   `SAME_MOMENT`. A reviewer who treats the page's title text as substantive
   content would flip these; the page body is otherwise identical.
2. **Counter surface, 45 pairs** — only `3 views → 11 views`. View counts are
   explicitly listed as volatile, so `SAME_MOMENT`.
3. **Timer insertion/removal, 9 pairs** (`p0068 p0127 p0146 p0194 p0229 p0245
   p0359 p0428 p0442`) — an `elapsed` vs numeric-seconds line is present in one
   frame only and shifts 5 following lines. The shifted lines are identical
   static prose and browser chrome; only timer chrome differs, so
   `SAME_MOMENT`. This is a genuine line-count change, not just a value change.
4. **Cross-visit timer reopenings, 24 pairs** (`p0004 p0036 p0050 p0067 p0073
   p0085 p0088 p0103 p0104 p0164 p0216 p0217 p0237 p0251 p0256 p0262 p0265
   p0271 p0313 p0324 p0341 p0381 p0385 p0398`) — `sameVisit=false`, page
   reopened up to 49 s later; only timer value and/or memory-usage readout
   differ (`p0324`, `p0398` are memory-readout only). The instructions say a
   revisit with nothing substantive changed is still the same moment, so
   `SAME_MOMENT`.
5. **Article paragraph swap, 24 pairs** (`p0013 p0063 p0066 p0092 p0100 p0101
   p0129 p0131 p0158 p0166 p0178 p0179 p0181 p0183 p0201 p0214 p0250 p0270
   p0275 p0305 p0309 p0323 p0386 p0408`) — one body paragraph line alternates
   between two different paragraphs. Both lines are truncated at 160 chars, but
   the visible text differs from the start and a paragraph change is an explicit
   `DIFFERENT_MOMENT` example, so these are `DIFFERENT_MOMENT`.
6. **Chat message appends, 44 pairs** — the message list gains 1–8 messages
   (`Message N: review notes posted for the capture round`), with line and
   content lengths growing. A chat list gaining a message is an explicit
   `DIFFERENT_MOMENT` example. 17 of the 44 have capped diff samples (listed in
   § `UNCERTAIN`); the visible samples and the line-count invariant make them
   decidable.
7. **Focus-only movement, 36 focus-surface pairs + 11 equal article pairs** —
   content is byte-identical and only the focused control differs; focus
   movement is explicitly volatile, so `SAME_MOMENT`. The other 9 focus-surface
   pairs are identical in every packet field except capture times.
8. **Observation for the overseer (not a label dispute):** four surfaces
   (`long`, `short`, `nested`, `focus`) contain no content-changing frame pairs
   at all — 180 pairs are byte-identical, of which 155 are identical in every
   packet field except ids/timestamps. If those pages carry volatility that the
   captured normalized content does not represent (for example nested-subtree
   state), the packet cannot show it. Labels follow the packet evidence; worth a
   corpus-design check only if those surfaces were meant to produce a
   different-moment signal.

## Mis-sampled pairs

None found. Checks run on the packet before labeling:

- Every pair shares one `surfaceKey`/domain/URL between its two frames; 45 pairs
  per surface, 10 surfaces.
- Template ids exactly match packet ids in order (`p0001`..`p0450`, unique).
- `deltaSeconds == frameB.capturedAt − frameA.capturedAt`, positive, 2–49 s;
  `capturedAt` and `corpusIndex` are ordered A-then-B.
- No pair repeats a `frameId`; `content.equal` and `content.hashEqual` agree;
  `changedLineCount == len(diff)` whenever the sample is complete, and 0 iff equal.

Minor packet wart, no label effect: for a few title pairs the pair-level
`windowTitle` and diff line 0 disagree by one title number, because the title
animates between the metadata capture and the content capture. Both values are
title chrome.

## Suggested adjudication list

All 450 labels are final from this labeler. If the overseer wants a second
opinion, the only pairs with anything to adjudicate are the judgment calls in
§ Ambiguous, in this order of value:

1. Article paragraph swap, 24 pairs — truncated 160-char lines.
2. Timer readout line insertion/removal, 9 pairs — line-count change.
3. Cross-visit reopenings, 24 pairs — revisit rule.
4. Capped chat diffs, 17 pairs — hidden positions.
5. Title surface, 45 pairs — title text classified as chrome.

No adjudication would change a label in this labeler's judgment; the list is for
audit transparency only.

## Validation

Checked after writing: header `pair_id,label`; 450 data rows; ids match the
packet exactly; no blank labels; labels only from the allowed set; `labels.jsonl`
ids and labels agree with the CSV. Command output:

```
header: ['pair_id', 'label']
data rows: 450
ids match packet: True
blank labels: 0
labels outside allowed: []
counts: {'SAME_MOMENT': 382, 'DIFFERENT_MOMENT': 68, 'UNCERTAIN': 0}
audit rows: 450
audit ids match: True
audit labels agree with CSV: True
audit confidence range: 4 5
audit rows missing reason: 0
pair ids unique: True
```

Label state: frozen for the overseer; the labels have not been shared with the
policy owner and are not to be scored against the product by this labeler.
