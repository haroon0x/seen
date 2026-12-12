# Phase 3 results: preregistered evaluation and accepted capture-identity fix

Status: Phase 3 complete. Stop before live canary (Phase 4).
Protocol: `phase1-capture-identity-v1`. Thresholds were **not changed**.
Independent labels are authoritative and were not edited.

## Frozen inputs verified

| File | SHA-256 | Check |
| --- | --- | --- |
| `eval/pairs/LABEL-TEMPLATE.csv` | `4913fcaf43cbb5f50e90bd44e1bb6902ba28d051aff3765372f32751a767df78` | matches freeze |
| `eval/pairs/labels.jsonl` | `263dee3ec591c0b543f78687da3d914c30d4f8d0cc7b42f6d7c969186af6fd6c` | matches freeze |
| `eval/pairs/pairs.jsonl` | `35fac05cfcf0e3d0e8249f852c9f558d27899a1cc4e469db217152d80fea48e` | matches freeze |
| `eval/pairs/LABEL-FREEZE.json` | — | 450 labels: 382 SAME, 68 DIFFERENT, 0 UNCERTAIN |

Baseline partition (pre-fix) replay SHA-256:
`a0b4c32dc314114372ede850540bad1f23fa3b818d7ae3c54c7e3282bf59caed`
Accepted partition (post-fix) replay SHA-256:
`43d1996624af1a150c9065c71a82557db059df1f71d02994b929ac44f95026cf`

Split contract from `eval/ACCEPTANCE.md` and `eval/thresholds.json`: 70% train
(310 pairs) / 30% holdout (140 pairs), stratified by stratum, fixed by sorted
pair id. All gate numbers below are holdout unless stated otherwise.

**The holdout is not a fresh blind set for the fix.** The baseline holdout run
happened first and showed one failing stratum. The fix was then derived from the
root cause and re-scored on the same frozen labels. No threshold, split or label
was changed after seeing the result, and the train split is also perfect, but a
future program should pre-register a new holdout before claiming generalization.

## Pre-registered gates, exactly as frozen

| Gate | Frozen threshold | Baseline | Accepted |
| --- | --- | --- | --- |
| Pairwise merge precision | point >= 0.93, lower CI >= 0.85 | 1.000 (CI 1.000) PASS | 1.000 (CI 1.000) PASS |
| Pairwise merge recall | point >= 0.80, lower CI >= 0.72 | 0.8824 (CI 0.822) PASS | 1.000 (CI 1.000) PASS |
| Pairwise merge F1 | point >= 0.86, lower CI >= 0.78 | 0.9375 (CI 0.902) PASS | 1.000 (CI 1.000) PASS |
| False-merge rate | point <= 0.05, upper CI <= 0.10 | 0.0000 (CI 0.000) PASS | 0.0000 (CI 0.000) PASS |
| Content retention | >= 0.98 | 1.000 PASS | 1.000 PASS |
| Duplicate-row rate | <= 0.01 | 0.000 PASS | 0.000 PASS |
| Self-capture rate | = 0.00 | 0.000 PASS | 0.000 PASS |
| Timeline hour accuracy | >= 0.99 | 1.000 PASS | 1.000 PASS |
| Ingest latency p95 | <= 50 ms | 3.5 ms PASS | 3.1 ms PASS |
| Agent UIA walk p95 | <= 1500 ms | 624 ms PASS | 624 ms PASS |
| timer-only recall | >= 0.90 | 1.000 PASS | 1.000 PASS |
| counter-only recall | >= 0.90 | 1.000 PASS | 1.000 PASS |
| **title-chrome-only recall** | **>= 0.80** | **0.000 FAIL** | **1.000 PASS** |
| focus-only recall | >= 0.90 | 1.000 PASS | 1.000 PASS |
| substantive-body false-merge | <= 0.02 | 0.000 PASS | 0.000 PASS |
| chat-change false-merge | <= 0.02 | 0.000 PASS | 0.000 PASS |

Verdict: baseline `FAIL` on exactly one gate; accepted policy `PASS` on every
gate. Holdout confusion matrix, accepted: TP 119, FP 0, TN 21, FN 0 (140 pairs).
All 450 pairs: TP 382, FP 0, TN 68, FN 0.

The 95% bootstrap interval on a perfect metric is the degenerate interval
`[1.000, 1.000]`; it expresses that zero errors were observed in this corpus, not
that the true error rate is zero.

## Non-trivial subset: the claim that does not depend on identical pairs

202 of the 450 pairs are byte-identical frames; 8 of 10 surfaces contain no
substantive change. Headline numbers must not be read as proof on changed
content. The non-trivial subset is defined by
`content.equal == false || content.changedLineCount > 0` (248 pairs all-split,
77 pairs on holdout: 56 SAME, 21 DIFFERENT).

| Non-trivial holdout | Baseline | Accepted |
| --- | --- | --- |
| Pairs | 77 (56 same / 21 different) | 77 (56 same / 21 different) |
| Precision | 1.000 [1.000, 1.000] | 1.000 [1.000, 1.000] |
| Recall | 0.750 [0.632, 0.857] | 1.000 [1.000, 1.000] |
| F1 | 0.857 [0.774, 0.923] | 1.000 [1.000, 1.000] |
| False-merge rate | 0.000 [0.000, 0.000] | 0.000 [0.000, 0.000] |
| True positives / false negatives | 42 / 14 | 56 / 0 |

The baseline's non-trivial recall gap is entirely the 14 holdout title pairs.
Trivial pairs were perfect in both runs (63 holdout pairs, recall 1.000).

## Per-stratum holdout results (accepted policy)

| Stratum | Pairs (same/diff) | Precision | Recall | False-merge | Gate |
| --- | --- | --- | --- | --- | --- |
| timer-only | 14 (14/0) | 1.000 | 1.000 | 0.000 | pass |
| counter-only | 14 (14/0) | 1.000 | 1.000 | 0.000 | pass |
| title-chrome-only | 14 (14/0) | 1.000 | 1.000 | 0.000 | pass |
| focus-only | 14 (14/0) | 1.000 | 1.000 | 0.000 | pass |
| substantive-body | 14 (7/7) | 1.000 | 1.000 | 0.000 | pass |
| chat-change | 14 (0/14) | n/a (no same pair) | n/a | 0.000 | pass |
| long-page | 14 (14/0) | 1.000 | 1.000 | 0.000 | pass |
| short-page | 14 (14/0) | 1.000 | 1.000 | 0.000 | pass |
| nested-ui | 14 (14/0) | 1.000 | 1.000 | 0.000 | pass |
| repeat-visit | 14 (14/0) | 1.000 | 1.000 | 0.000 | pass |

Baseline differed only in `title-chrome-only`: precision/recall 0.000, 14 false
splits, which failed the stratum gate. Chat and substantive-body are measured by
the false-merge gate because they contain only different-moment pairs on the
holdout.

## Root cause: every misclassification accounted for

Evidence: `eval/evidence/root-cause-baseline.json`,
`eval/evidence/root-cause-accepted.json` (all 450 pairs classified).

**Baseline: 0 false merges, 45 false splits.** All 45 are title-chrome-only
pairs, all classified as `false-split:document-title-url-line-retained`.
Accepted: 0 false merges, 0 false splits.

The failure chain:

1. The title page rewrites `document.title` on a 2-second timer. The window
   title and the UIA tree are read a moment apart, so the frame's
   `windowTitle` can carry title stamp N while the accessibility tree's
   Document node carries stamp N+1 ("title-stamp race").
2. Chromium exposes the Document accessible name as
   `"<document title>: <url>"`. Because the title stamp differs, the old
   exact-title match did not remove it; the line is longer than the 40-character
   title allowance, so the `line.startsWith(title)` fallback kept it.
3. The changed line is not a volatile token by the write path's heuristic, so
   the recent near-duplicate merge refused it and the frame became a new
   snapshot. Result: one snapshot per frame, 45 title SAME pairs split.

Timer insertion/removal was also checked: the corpus timer page keeps a stable
line count after normalization, so there were no line-shift failures in the
labels. The checked-in conformance fixture adds them explicitly (clock line
appears, disappears and changes value) and they merge through the existing
volatile near-duplicate rule.

False merges: none. No pair labeled different moment was merged. Precision was
1.000 across both splits before and after the fix.

## Ablation (holdout, frozen labels)

Every simulated variant is a pure identity function over the same resolved
frames; production code was not weakened to run one. `current_production` is the
real `ingestFrame` replay before the fix. Paired comparison is against that
baseline policy: McNemar exact test on per-pair correctness, `b/c` = discordant
pairs where production was correct / variant was correct, and a paired bootstrap
accuracy delta (95%).

| Variant | Precision | Recall | F1 | False-merge | Non-trivial recall | Dup-row rate | Retention | b/c | McNemar p |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| current_production (baseline) | 1.000 | 0.882 [0.822, 0.939] | 0.938 | 0.000 | 0.750 | 0.000 | 1.000 | — | — |
| exact_hash | 1.000 | 0.529 [0.441, 0.618] | 0.692 | 0.000 | 0.000 | 0.000 | 1.000 | 42/0 | 4.5e-13 |
| stripped_hash | 1.000 | 0.546 [0.458, 0.635] | 0.707 | 0.000 | 0.036 | 0.000 | 1.000 | 40/0 | 1.8e-12 |
| focus_in_hash | 1.000 | 0.403 [0.316, 0.492] | 0.575 | 0.000 | 0.036 | 0.082 | 1.000 | 57/0 | 1.4e-17 |
| volatile_token_normalization | 1.000 | 0.908 [0.851, 0.957] | 0.952 | 0.000 | 0.804 | 0.000 | 1.000 | 3/6 | 0.508 |
| volatile_line_drop | 1.000 | 0.882 [0.822, 0.939] | 0.938 | 0.000 | 0.750 | 0.000 | 1.000 | 0/0 | 1.000 |
| title_url_fix_hash | 1.000 | 0.580 [0.492, 0.669] | 0.734 | 0.000 | 0.107 | 0.000 | 1.000 | 40/4 | 1.7e-08 |
| recent_similarity 0.95 | 0.985 | 0.546 [0.458, 0.635] | 0.703 | 0.048 | 0.036 | 0.000 | 0.923 | 41/0 | 9.1e-13 |
| recent_similarity 0.80 | 0.915 | 1.000 [1.000, 1.000] | 0.956 | 0.524 [0.312, 0.750] | 1.000 | 0.000 | 0.667 | 11/14 | 0.690 |

Decisions:

- **Rejected: exact hash.** Significantly worse than production (recall 0.529,
  p = 4.5e-13); volatile chrome splits rows.
- **Rejected: stripped hash alone.** Significantly worse (recall 0.546,
  p = 1.8e-12); stripping titles is necessary but the near-duplicate merge is
  what absorbs changing values.
- **Rejected: focus in hash.** Significantly worse (recall 0.403, p = 1.4e-17)
  and creates duplicate rows (rate 0.082); confirms Phase 1's removal of focus
  from identity.
- **Rejected: volatile-token normalization (global).** It scores well on this
  corpus (recall 0.908, false-merge 0) but replaces every number in body text
  with a placeholder. On this corpus no labeled different-moment pair differs
  only by a number, so the false-merge risk is unmeasured; that over-normalizes
  dates, prices, counts and codes and violates "prefer false splits over false
  merges". Not adopted.
- **Rejected: volatile line dropping alone.** Identical to production on this
  corpus (p = 1.000) and adds no evidence beyond the existing near-duplicate
  rule.
- **Rejected: title/URL hash alone.** It removes the right line (4 title pairs
  cross the McNemar threshold) but as a hash-only policy it loses the volatile
  merge, so overall recall drops to 0.580.
- **Rejected: recent-similarity 0.95.** Merges too little, retention drops to
  0.923 (it merges chrome away from content), no gain.
- **Rejected: recent-similarity 0.80.** Highest F1 (0.956) and perfect recall,
  but false-merge rate 0.524, far above the 0.05 gate. Automatically merging
  near-identical frames is exactly the failure mode the acceptance doc forbids.
- **Accepted: targeted chrome stripping in `stripWindowTitleLines`.** Drop
  generic browser-title lines, tab-memory suffix lines and Chromium's
  `"<document title>: <url>"` Document accessible-name lines before the
  identity hash. This removes the title-stamp race from identity without
  touching body content: `body` keeps the full redacted text, only
  `content` and the hash lose the chrome lines. Validation on the frozen
  holdout: precision 1.000, recall 1.000, F1 1.000, false-merge 0.000,
  non-trivial recall 1.000, every pre-registered gate passes, snapshot count
  28 -> 19 (title surface 10 -> 1, all other surfaces unchanged), duplicate
  and self-capture rates unchanged at 0.

## What changed in production

`src/memory/ingest.ts`, `stripWindowTitleLines`:

- Added a generic chrome-line test: a line is chrome when it is a browser-title
  line (`… - Google Chrome|Brave|Edge|Firefox|…`), a tab-memory suffix
  (`… - Memory usage - 18.4 MB`), or a Document accessible name
  (`…: https://…`).
- Kept the existing exact-title and 40-character rules.
- Behavior is limited to the identity `content`; `body` retains the verbatim
  redacted text, so no content is lost from the evidence row.

No other production file changed for policy. `src/memory/boilerplate.ts` and
`src/api/today.ts` were not modified: the evidence did not require it.

## Conformance fixture

`eval/conformance/` is checked in and replayed by CI:

- `raw-frames.jsonl` — 18 synthetic raw UIA frames, no captured screen content.
- `expected-partition.jsonl` — expected partition, byte-compared by tests.
- `expected-summary.json` — expected summary, compared by tests.

Cases: title-stamp race (three frames -> one snapshot), timer clock line
insertion/removal/value change (four frames -> one snapshot), appended chat
messages (three frames -> three snapshots), changed article paragraph (two
frames -> two snapshots), focused password field (ignored `secure_input`), Koi's
own UI (ignored `blacklisted`), clock jump backward (no negative dwell, one
snapshot) and a DST hour boundary (two activity hours, timeline accuracy 1).
Regenerate with `bun src/eval/build-conformance.ts` only when identity policy
intentionally changes; record the reason in `eval/DECISION-LOG.md`.

Tests cover replay determinism, idempotence, order independence, restart
recovery, malformed journal rows, malformed frame fields and secure fields.

## Reproduce

```sh
cd <repo root>

# 1. verify frozen labels against eval/pairs/LABEL-FREEZE.json
python3 - <<'PY'
import json, hashlib
f=json.load(open('eval/pairs/LABEL-FREEZE.json'))['files']
for key in ('csv','audit','pairs'):
    p=f[key]['path']; assert hashlib.sha256(open(p,'rb').read()).hexdigest()==f[key]['sha256'], key
print('frozen inputs verified')
PY

# 2. replay the labeled corpus (local corpus in /tmp/koi-eval-raw)
bun src/eval/replay.ts --journal /tmp/koi-eval-raw/corpus.frames.jsonl --out /tmp/koi-eval-raw/replay-accepted

# 3. score the frozen holdout with the frozen thresholds
bun src/eval/score.ts \
  --pairs eval/pairs/pairs.jsonl --labels eval/pairs/LABEL-TEMPLATE.csv \
  --partition /tmp/koi-eval-raw/replay-accepted/partition.jsonl \
  --snapshots /tmp/koi-eval-raw/replay-accepted/snapshots.jsonl \
  --thresholds eval/thresholds.json \
  --replay-summary /tmp/koi-eval-raw/replay-accepted/summary.json \
  --latency /tmp/koi-eval-raw/replay-accepted/latency.json \
  --manifest eval/manifest.json --split holdout \
  --out /tmp/koi-eval-raw/score-accepted-holdout.json

# 4. ablation and root cause
bun src/eval/ablation.ts --out /tmp/koi-eval-raw/ablation.json
bun src/eval/root-cause.ts --partition /tmp/koi-eval-raw/replay-accepted/partition.jsonl --out /tmp/koi-eval-raw/root-cause.json

# 5. conformance
bun src/eval/build-conformance.ts   # only after an intentional policy change
bun test tests/eval-conformance.test.ts

# 6. full verification
bun run typecheck && bun test
```

Checked-in evidence: `eval/evidence/baseline-*.json`, `accepted-*.json`,
`ablation.json`, `root-cause-*.json`.

## Remaining failure modes and what is still unknown

- **Corpus scope.** Ten synthetic surfaces, one capture round, one machine, 110
  frames. 202 pairs are identical and only article (45 pairs: 21 SAME / 24
  DIFFERENT) and chat (45: 1 / 44) contain substantive change. The non-trivial
  table above is the defensible claim; the aggregate perfect score is not.
- **Perfect metrics and degenerate CIs.** With zero errors the bootstrap
  interval collapses to `[1, 1]`. That is a lower bound on evidence, not a
  guarantee. A new, independent holdout is needed before generalizing.
- **Numeric substantive change is unmeasured.** The corpus has no labeled
  different-moment pair that differs only by a number. The safe reading is that
  global volatile-token normalization remains rejected, not that it is proven
  safe; a future corpus should add "same layout, one number changed in body
  text" pairs.
- **Generic chrome-line rule breadth.** The new `…: https://…` rule is limited
  to identity content. A page whose only substantive change is a single
  `label: URL` line would be merged; `body` still retains the full text, but a
  later pair packet should include that case to measure it.
- **Capture race still exists in the agent.** The fix tolerates a title stamp
  that differs from the UIA tree; it does not make the agent read the title
  atomically. A future agent change can remove the race, but Phase 3 scope did
  not include the agent.
- **Off-screen corpus capture.** Frames came from an off-screen, never-activated
  real browser window; text, URL, title and local focus are faithful, but
  foreground-specific animation or rendering states are not covered.
- **Live behavior is unproven.** Phase 3 stops before the canary. The accepted
  policy has not run on the live `~/.koi` database, and no live claim is made.
- **Timeline/DST.** Ingest credits the UTC hour of the frozen frame clock, which
  is DST-safe; the local-time display mapping was not re-evaluated here because
  no timeline code changed.
