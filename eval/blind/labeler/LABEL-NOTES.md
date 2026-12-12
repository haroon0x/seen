# Independent blind labels — Phase 3c

Labeler: fresh independent pass (did not write the packet or the product, did not
read the parent packet, strata, plan, policy, replay output or prior labels).
Input only: `pairs.jsonl`, `SCHEMA.md`, `LABEL-INSTRUCTIONS.md`, `PACKET-NOTE.md`,
`LABEL-TEMPLATE.csv` in this directory.

## Counts

| Label | Rows |
| --- | --- |
| SAME_MOMENT | 188 |
| DIFFERENT_MOMENT | 128 |
| UNCERTAIN | 6 |
| **Total** | **322** |

Per page hint (all rows labeled, no blanks):

| hint | SAME | DIFF | UNCERTAIN |
| --- | --- | --- | --- |
| ledger-a | 0 | 15 | 6 |
| ledger-b | 9 | 12 | 0 |
| ledger-c | 11 | 10 | 0 |
| ledger-d | 11 | 10 | 0 |
| ledger-e | 21 | 0 | 0 |
| ledger-f | 21 | 0 | 0 |
| ledger-g | 21 | 0 | 0 |
| ledger-h | 9 | 12 | 0 |
| ledger-i | 0 | 21 | 0 |
| ledger-j | 9 | 12 | 0 |
| ledger-k | 9 | 12 | 0 |
| ledger-l | 9 | 12 | 0 |
| ledger-m | 9 | 12 | 0 |
| ledger-n | 28 | 0 | 0 |
| ledger-o | 21 | 0 | 0 |

## Rules applied

- `content.equal`/`hashEqual` true and `changedLineCount` 0 → SAME_MOMENT
  (identical normalized content; 129 rows, 45 of them with focus movement only).
  "Same page reopened later with nothing substantive changed" covers the 12
  identical ledger-n rows and the three equal ledger-b rows.
- Volatile chrome, SAME_MOMENT even though the text line changed:
  - timer / elapsed line changes and appears/disappears (ledger-e, 16 of its 21
    rows changed, 5 identical): e.g. `Elapsed: 9 s` ↔ `Elapsed: 4 s`, or the
    line absent in one frame;
  - view counters (ledger-f, 21 rows): `8 views` ↔ `15 views`;
  - window-tab title rev-strings as chrome: `Workspace Ledger A · rev 14 -
    Google Chrome` → `... rev 17 ...` (chrome line only, see ledger-a note);
  - memory/status readouts of the captured window (ledger-n 16 rows, ledger-b 6
    rows): `Workspace Ledger N - Memory usage - 20.9 MB` ↔ `...20.8 MB`;
  - focus/hover/caret movement (chrome) with identical content.
- Substantive page content changed, DIFFERENT_MOMENT: long prose sentence
  replaced (ledger-h/m), message/note list gained items (ledger-i), note edited
  (ledger-j `Note 2: draft reviewed` ↔ `draft ready`), form/list values
  (ledger-k `Quality`/`Owner`), a number (ledger-d `Budget limit: 1200` ↔
  `1300 USD`), a code line (ledger-l `const retryDelay = 9000` ↔ `8000`).
- Chrome-lookalike body lines are page content, DIFFERENT_MOMENT when they
  change: `Reference: https://example.com/a` ↔ `.../b` (ledger-b),
  `Status - Chrome` ↔ `Status - Brave` (ledger-c), and the title/URL-shaped
  page header `Workspace Ledger A · rev N: http://…/ledger-a` (ledger-a).
- Window-title-only, tab-title-only, address-bar-chrome-only and
  memory-readout-only changes were treated as chrome (SAME_MOMENT), never as
  body changes.

## Ambiguous cases (judgment calls)

1. **ledger-a, 15 shown pairs (confidence 3 in `labels.jsonl`).** All lines that
   change are revision-bearing: window title, a page-body header line of the
   form `Workspace Ledger A · rev N: http://…/ledger-a`, and the window
   memory/status readout. I labeled the first two as chrome (volatile) but the
   body header as page content, so any pair that shows the header value moving
   is DIFFERENT_MOMENT. Rationale: the header is inside the page body and
   resembles a title/URL, which the instructions treat as content, and it is not
   a chrome readout. The competing reading is that `rev` is a render/revision
   counter everywhere and the whole family is SAME_MOMENT. If the corpus intends
   that, these 15 rows flip to SAME; the six rows below would flip to SAME as
   well (not UNCERTAIN). This is the one systematic ambiguity in the packet.
2. **ledger-b / ledger-n memory readouts vs body change.** In 6 ledger-b rows and
   all 16 changed ledger-n rows the only change is the memory readout; taken as
   volatile chrome (SAME). The 6 ledger-b rows with delta 46–52 s also have a
   focus change; both are chrome.
3. **Timer line appearing/disappearing** (ledger-e, 11 rows) was followed
   literally per the instruction (`SAME_MOMENT`), even though it inserts a line
   and shifts the chrome lines after it.
4. **Body-line truncation at 160 chars** (24 diff entries ending in `…`, the two
   long prose variants). Both variants differ within their visible prefix, so
   the truncation does not change any decision.

## UNCERTAIN rows (6)

`p0059, p0096, p0170, p0218, p0227, p0278` (all ledger-a, confidence 3).

Reason: `changedLineCount = 20`, but the diff shows only the first six changed
line positions (all window-title/toolbar chrome plus positional shifts). The
page-body header line (`L12`, where the substantive change lives in every shown
ledger-a pair) is among the 14 hidden positions, so the packet cannot confirm or
exclude a substantive page-content change. In `p0170`, `p0227` and `p0278` the
`contentLength` delta (+47) is not fully explained by the visible title-chrome
edits (+45 with separator) and implies two additional hidden one-character
changes, consistent with the body header and memory line both moving. All six
share the same later frame, which carries a transient duplicate title line.

## Corpus-design concerns

1. **Positional diff + six-line cap creates undecidable rows.** The diff is a
   positional line comparison. When a chrome line appears or disappears (here a
   transient second window/title line `Workspace Ledger A · rev 15 - Google
   Chrome`), every later line position differs, so `changedLineCount` becomes 20
   and the six-line diff budget is spent on chrome shifts, hiding the one
   substantive line. An edit-script/opcode diff (equal/replace/insert/delete
   blocks) with long unchanged runs collapsed would show `≈4` changed lines and
   make these rows decidable. Alternatively the packet could emit the first
   changed lines *after* shift artifacts, or omit the transient title line from
   captures.
2. **Six of 322 rows (1.9%) are undecidable from this packet.** They are not
   mis-sampled, but if the scorer treats UNCERTAIN as a loss they will depress
   agreement for reasons that live in the packet, not in the labeler or the
   policy. Recommend scoring them as excluded or reporting them separately.
3. **ledger-a is a double-edged trap.** It places the same volatile `rev` value
   in a window title (chrome) and in a page-body header (content). That is a
   legitimate test of the "body line that looks like chrome is content" rule,
   but it is also the only family whose SAME/DIFF reading depends on which
   instruction sentence takes precedence ("render/view counters" vs "a content
   line that resembles a title or URL is still content"). If the intended
   reading is "rev is a counter everywhere", the instructions should say so.
4. **No sampling defects found.** Every pair keeps one app for both frames and
   frame times are ordered; 306 pairs are same-visit, and the 16 different-visit
   brave pairs are the memory-readout family (volatile chrome). 129 pairs
   (40.1%) are byte-identical content; the changed subset covers all three label
   categories.

## Validation

- `LABEL-TEMPLATE.csv`: 322 data rows, header `pair_id,label`, ids exactly
  `p0001`…`p0322` in template order, no blanks, only the three allowed labels,
  no duplicates.
- `eval/blind/labeler/pairs.jsonl` untouched; sha256
  `872ce88284703d92faf56581da6261c629a1c6c66cd61fb78bfe1d21d48d95e3` matches
  `SANITIZE.json`.
- `labels.jsonl` (audit) joins 1:1 with the CSV and adds confidence 1–5 and a
  short reason per row (301 rows confidence 5; 21 rows confidence 3 = the 15
  ledger-a judgment rows plus the 6 UNCERTAIN rows).
