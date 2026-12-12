# Phase 3 decision log: capture-identity policy

Every entry states the evidence, the decision, and what was deliberately not
done. Thresholds, split and labels are frozen; none of them changed in Phase 3.

Commits in this phase:

- `526d235` fix(ingest): strip title/URL accessibility chrome that split
  title-only rows
- `6f92657` feat(eval): ablation, root-cause and non-trivial subset scoring
  evidence
- `2e2d9cc` test(eval): checked-in capture-identity conformance fixture and
  replay suite

## D0. Frozen inputs verified before scoring

Evidence: SHA-256 of `LABEL-TEMPLATE.csv`, `labels.jsonl`, `pairs.jsonl` match
`LABEL-FREEZE.json`; 450 labels = 382 SAME / 68 DIFFERENT / 0 UNCERTAIN.
Replayed corpus partition reproduced the Phase 1 SHA-256
`a0b4c32dc314114372ede850540bad1f23fa3b818d7ae3c54c7e3282bf59caed`.
Decision: score the frozen holdout exactly as pre-registered. No relabeling, no
threshold change, no split re-draw.

## D1. Baseline: one gate fails, the rest pass

Evidence (`eval/evidence/baseline-holdout.json`, `baseline-all.json`):
holdout precision 1.000, recall 0.8824, F1 0.9375, false-merge 0.000; the only
failing pre-registered gate is `stratum:title-chrome-only:recall` (0.000 vs
0.80). All 45 false splits in the corpus are title pairs; there are zero false
merges. Overall recall is 0.8822 on all 450 pairs, but 202 pairs are identical
frames, so the headline number is not the claim; non-trivial holdout recall is
0.750.

Decision: treat title-only splitting as the failure to fix. Do not touch any
other gate, threshold, or other stratum.

## D2. Root cause of every misclassification

Evidence (`eval/evidence/root-cause-baseline.json`): 0 false merges, 45 false
splits, all classified as the Chromium Document accessible-name line
`"<document title>: <url>"` surviving the title strip.

Chain: the test page rewrites `document.title` every 2 seconds. The agent reads
the window title and walks the UIA tree a moment apart, so a frame can pair
window title stamp N with a Document node stamped N+1. The old strip matched
only the exact title, and the 40-character allowance does not cover the URL
suffix, so the line stayed in the identity content. Its value is not a volatile
token by the write path heuristic, so the recent near-duplicate merge refused
it. One frame became one snapshot.

Decision: fix the normalization, not the labels and not the threshold. Prefer a
false split over a false merge: only strip lines that are chrome by shape.

## D3. Rejected variants (ablation on the frozen holdout)

Evidence (`eval/evidence/ablation.json`). Paired tests are exact McNemar on
per-pair correctness against the baseline production policy; `b/c` is
baseline-correct / variant-correct.

- Exact hash. Recall 0.529 [0.441, 0.618], F1 0.692, 42/0 discordant,
  p = 4.5e-13. Volatile chrome splits rows. Rejected.
- Stripped hash. Recall 0.546 [0.458, 0.635], F1 0.707, p = 1.8e-12. Title
  stripping alone is not the merge rule. Rejected.
- Focus in hash. Recall 0.403 [0.316, 0.492], duplicate-row rate 0.082,
  p = 1.4e-17. Confirms focus must stay out of identity. Rejected.
- Global volatile-token normalization (every number to a placeholder). Recall
  0.908 [0.851, 0.957], false-merge 0.000 on this corpus, McNemar p = 0.508.
  Rejected despite the score: no labeled different-moment pair differs only by a
  number, so the false-merge risk on dates, prices, counts and codes is
  unmeasured, and the rule over-normalizes body text. A future corpus must add
  "same layout, one number changed" pairs before this can be reconsidered.
- Volatile line dropping alone. Recall 0.882, identical to production
  (p = 1.000). Adds no evidence beyond the existing near-duplicate rule.
  Rejected.
- Title/URL hash alone. It does remove the right line (4 title pairs become
  correct) but as a hash-only policy loses the volatile merge: recall 0.580,
  p = 1.7e-08. Rejected as a complete policy; adopted as a normalization rule
  inside production (D4).
- Recent similarity 0.95. Recall 0.546, content retention 0.923, p = 9.1e-13.
  Merges too little and loses chrome into content. Rejected.
- Recent similarity 0.80. Recall 1.000 and F1 0.956, but false-merge rate
  0.524 [0.312, 0.750], far above the 0.05 gate, and content retention 0.667.
  Automatic near-identical merging is the forbidden failure mode. Rejected.

## D4. Accepted: targeted chrome stripping in `stripWindowTitleLines`

Evidence: D2 root cause plus the title/URL rule reaching the right pairs in D3
and the frozen holdout scoring after the change
(`eval/evidence/accepted-holdout.json`, `accepted-all.json`).

Change (`src/memory/ingest.ts`):
generic chrome lines are removed from identity content when they are a browser
title line (`… - Google Chrome|Brave|Edge|Firefox|…`), a tab-memory suffix
(`… - Memory usage - 18.4 MB`), or Chromium's Document accessible name
(`…: https://…`). The existing exact-title, prefix and 40-character rules stay.
`body` still stores the full redacted text; only `content` and the hash lose
chrome. No other production policy file changed.

Validation on the frozen holdout: precision 1.000, recall 1.000, F1 1.000,
false-merge 0.000, non-trivial recall 0.750 -> 1.000, every pre-registered gate
PASS. Snapshot count 28 -> 19 (title surface 10 -> 1, all other surfaces
unchanged), duplicate and self-capture rates still 0, content retention 1.000,
ingest p95 3.1 ms, UIA walk p95 624 ms.

Caveat recorded in `eval/RESULTS.md`: the holdout was observed once at baseline
before the fix, so the post-fix holdout is a validation check on frozen labels,
not a fresh blind set. Thresholds and labels did not change.

## D5. Conformance fixture

Evidence: a policy change that only fixes this corpus can regress later. Decision:
check in `eval/conformance/` with title-stamp race, timer line insertion/removal,
chat append, article paragraph change, secure field, self-capture, clock jump
backward and DST boundary cases; replay determinism, idempotence, order
independence, restart recovery, malformed trees and malformed frame fields are
tested. Expected partition and summary are generated by the real replay path.

## D6. What was deliberately not changed

- `src/memory/boilerplate.ts` and `src/api/today.ts`: no evidence required a
  change. Timeline hour accuracy was already 1.000 and DST-safe at ingest.
- Thresholds, train/holdout split, pair packet and labels: frozen.
- Capture agent: the title-stamp race still exists there. Normalization now
  tolerates it; removing the race is agent work outside Phase 3 write scope.
- Live database and daemon: untouched; Phase 3 stops before live canary.

## D7. Open questions for the next program

1. Build a pair corpus with numeric substantive changes (same layout, one number
   changed) to test volatile-token normalization safely.
2. Add a pair where the only substantive change is a `label: URL` line to
   measure the breadth of the generic chrome rule.
3. Freeze a new independent holdout before claiming generalization from the
   perfect post-fix score.
4. Decide whether the agent should read the window title after the UIA walk to
   remove the title-stamp race at capture time.
