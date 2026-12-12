# Pre-registered acceptance thresholds

Status: **PRE-REGISTERED_BEFORE_LABELS**
Protocol: `phase1-capture-identity-v1`
Written: 2026-11-27, before the independent labeler received the packet.
Machine-readable copy: `eval/thresholds.json`
SHA-256 of `eval/thresholds.json` at freeze: `05741cb1bdc7965716e1c84ca1d3ee4146b59e38f6ac4dbfea5476939767e7ed`

These thresholds were fixed before any real pair was labeled. Nothing in this
file was adjusted after seeing labels, because no labels existed when it was
committed. The descriptive baseline in "Measured baseline" is unlabeled system
behavior, not a score.

This phase does not tune dedupe, boilerplate or timeline policy. If the
current policy fails a gate below, the failure is a Phase 2 input, not a reason
to move the gate.

## Protocol artifacts

| Artifact | Value |
| --- | --- |
| Raw corpus | 110 frames, 10 surfaces, 3 browser processes, captured off-screen without activation |
| Replay partition SHA-256 | `a0b4c32dc314114372ede850540bad1f23fa3b818d7ae3c54c7e3282bf59caed` |
| Pair packet | `eval/pairs/pairs.jsonl`, 450 pairs, 10 strata x 45 pairs, no labels |
| Pair split | 70% train / 30% holdout, stratified by stratum, fixed by sorted pair id |
| Labels | `LABEL-TEMPLATE.csv` filled by one independent labeler |
| Scorer | `src/eval/score.ts`, thresholds loaded from `eval/thresholds.json` |
| Gate split | holdout only |

## Metric definitions

Labels are the ground truth. For each labeled pair, the prediction is whether
the replay partition puts the two frames in one snapshot (`sameSnapshot`).

Positive class = `SAME_MOMENT` (the pair should be one snapshot).

| Metric | Definition | Source |
| --- | --- | --- |
| Pairwise merge precision | TP / (TP + FP). Of pairs the policy merges, the share labeled same moment | labels + partition |
| Pairwise merge recall | TP / (TP + FN). Of pairs labeled same moment, the share the policy merges | labels + partition |
| Pairwise merge F1 | Harmonic mean of precision and recall | derived |
| False-merge rate | FP / (FP + TN). Of pairs labeled different moment, the share the policy wrongly merges | labels + partition |
| Content retention rate | Of substantive changed lines in distinct-moment pairs that the policy keeps apart, the share still present in the stored `body` of the snapshot that contains that frame. Truncated diff lines are checked as prefixes; lines with redaction markers are skipped | labels + partition + `snapshots.jsonl` |
| Duplicate-row rate | Exact duplicate rows / screen snapshots in the replay DB (`GROUP BY surface, content HAVING COUNT(*) > 1`, duplicates = sum(n-1)) | `summary.json` |
| Self-capture rate | Rows that are Koi's own UI / all replayed snapshots | `summary.json` + `src/memory/self.ts` |
| Timeline hour accuracy | Accepted frames whose snapshot has an `activity_events` row in the hour of their frozen capture clock / accepted frames | `summary.json` |
| Ingest latency p95 | p95 wall time of one `ingestFrame` call during replay | `latency.json` |
| Agent UIA walk p95 | p95 `walkDurationMs` measured by the Windows capture agent | `eval/manifest.json` (`captures.uiaWalkMs.p95`) |

`UNCERTAIN` labels are excluded from point estimates and reported separately.
Unlabeled packet pairs make the verdict `INCOMPLETE`; they are never treated as
negative.

## Pre-registered thresholds (holdout split)

Point thresholds apply to the point estimate. CI thresholds apply to the 95%
percentile bootstrap interval (10,000 resamples, seed 20261127, confidence
0.95). For higher-is-better metrics the lower CI bound is gated; for
lower-is-better metrics the upper CI bound is gated.

| Metric | Direction | Point gate | CI gate |
| --- | --- | --- | --- |
| Pairwise merge precision | higher | >= 0.93 | lower bound >= 0.85 |
| Pairwise merge recall | higher | >= 0.80 | lower bound >= 0.72 |
| Pairwise merge F1 | higher | >= 0.86 | lower bound >= 0.78 |
| False-merge rate | lower | <= 0.05 | upper bound <= 0.10 |
| Content retention rate | higher | >= 0.98 | none |
| Duplicate-row rate | lower | <= 0.01 | none |
| Self-capture rate | lower | = 0.00 | none |
| Timeline hour accuracy | higher | >= 0.99 | none |
| Ingest latency p95 | lower | <= 50 ms | none |
| Agent UIA walk p95 | lower | <= 1500 ms | none |

Bootstrap intervals are required for every pairwise metric; a missing interval
fails the CI gate.

### Per-stratum gates

Stratum names are the volatility types. The labeler only saw opaque codes.

| Stratum | Metric | Gate |
| --- | --- | --- |
| timer-only | recall | >= 0.90 |
| counter-only | recall | >= 0.90 |
| title-chrome-only | recall | >= 0.80 |
| focus-only | recall | >= 0.90 |
| substantive-body | false-merge rate | <= 0.02 |
| chat-change | false-merge rate | <= 0.02 |

## Train/holdout split

- 70% train / 30% holdout, stratified by stratum.
- Assignment is deterministic: within each stratum, pairs sorted by `pairId`,
  first `floor(0.7 * n)` go to train, the rest to holdout. The same split
  function is in `src/eval/score.ts`.
- Thresholds are evaluated on holdout only. Train metrics may be reported for
  debugging but never substitute for the holdout verdict.
- The split is fixed by `eval/thresholds.json` (`trainFraction`, `seed`) and may
  not be re-drawn after labels are seen.

## Labels are authoritative

- The label csv is the only ground truth. No heuristic, model, agent note or
  policy output may override a label.
- Every packet pair must be labeled `SAME_MOMENT`, `DIFFERENT_MOMENT` or
  `UNCERTAIN`; blanks are a labeling failure, not a label.
- A verdict is `INCOMPLETE` when any pair in the gated split is unlabeled, fewer
  than 400 packet pairs are labeled, or more than 10% of labels are `UNCERTAIN`.
- The labeler must not read `STRATA.md`, this file, `eval/thresholds.json`,
  `docs/EVAL-PLAN.md`, the replay output or Koi's identity source before labels
  are frozen.

## Verdict

- `PASS`: every point gate and CI gate and every stratum gate passes on the
  holdout split, and the label completeness rules hold.
- `FAIL`: labels are complete but at least one gate fails.
- `INCOMPLETE`: labels are missing or too uncertain to decide.

A `FAIL` blocks promoting the evaluated capture-identity build until the failing
behaviors are fixed and the fixed build is re-scored on the same frozen holdout.

## What would falsify the approach

These are pre-registered falsifiers. Any one of them means the current
capture-identity approach does not meet the product bar, even if the aggregate
F1 passes:

1. **False merges on substantive change.** A holdout false-merge rate above
   0.10 (upper CI bound), or more than 2% of substantive-body or chat-change
   pairs merged. Merging two different moments corrupts memory; a split is
   recoverable, a wrong merge is not.
2. **Volatile chrome splits rows.** Holdout recall below 0.80 on timer-only or
   counter-only, or below 0.80 on title-chrome-only, or below 0.90 on
   focus-only. These are exactly the changes the identity system exists to
   absorb.
3. **Content loss.** Content retention below 0.98, i.e. the pipeline drops
   substantive lines it should have kept.
4. **Duplication.** Duplicate-row rate above 0.01, or any exact duplicate group
   in the replay database.
5. **Self-capture.** Any self-captured row in the replay database.
6. **Time accounting drift.** Timeline hour accuracy below 0.99, i.e. a frame
   credited to the wrong hour of its own frozen clock.
7. **Unusable capture cost.** Ingest p95 above 50 ms or agent UIA walk p95 above
   1500 ms, which would make the capture loop miss its cadence on ordinary
   hardware.
8. **Unreliable measurement.** A replay partition that is not byte-identical
   across two runs of the same journal and order, or a partition that changes
   silently when the journal is replayed in a seeded shuffle for the
   order-independent fixtures.

## Measured baseline (unlabeled, descriptive only)

Recorded from the Phase 1 corpus on one machine on 2026-11-27. This is not a
pairwise score: no labels existed. It exists so the scorer has system-level
inputs and so Phase 2 can compare like with like.

| Measurement | Value |
| --- | --- |
| Corpus frames / surfaces / browser processes | 110 / 10 / 3 (Chrome, Edge, Brave) |
| Replay frames -> snapshots | 110 -> 28 (28 inserted, 82 updated, 0 ignored) |
| Sightings per screen snapshot | 3.9 |
| Exact duplicate groups / duplicate rows | 0 / 0 |
| Self-captured rows | 0 |
| Timeline hour accuracy | 1.00 (110/110) |
| Ingest latency p50 / p95 / max | 0.73 ms / 2.73 ms / 6.36 ms |
| Agent UIA walk p50 / p95 / max | 320 ms / 624 ms / 865 ms |
| Frame node count p50 / p95 / max | 44 / 92 / 92 |
| Replay frame-rebuild mismatches vs captured frame | 0 of 110 |

Per-surface frames -> snapshots in that replay:

| Surface | Frames | Snapshots |
| --- | --- | --- |
| chrome \| timer.seen.eval.localhost | 10 | 1 |
| chrome \| timer-revisit.seen.eval.localhost | 20 | 1 |
| chrome \| counter.seen.eval.localhost | 10 | 1 |
| chrome \| title.seen.eval.localhost | 10 | 10 |
| chrome \| focus.seen.eval.localhost | 10 | 1 |
| chrome \| article.seen.eval.localhost | 10 | 2 |
| chrome \| chat.seen.eval.localhost | 10 | 9 |
| chrome \| long.seen.eval.localhost | 10 | 1 |
| msedge \| short.seen.eval.localhost | 10 | 1 |
| brave \| nested.seen.eval.localhost | 10 | 1 |

The title surface producing one snapshot per frame is a descriptive observation
for Phase 2, not a threshold change: the changed line is the Document
accessible name that embeds the changing page title, and that line is longer
than the chrome heuristic's window-title allowance. No policy was changed in
Phase 1.

## Amendment policy

Changing `eval/thresholds.json` after labeling starts requires a protocol
amendment recorded in this file with: the old and new threshold, the reviewer,
the reason, and the date. A scored build must state which thresholds revision
and SHA-256 it used. Silent threshold changes invalidate the score. The only
allowed non-amendment change is adding reporting fields that do not alter gate
semantics.

## Scoring procedure (overseer only)

```sh
bun src/eval/score.ts \
  --pairs eval/pairs/pairs.jsonl \
  --labels /path/to/labeled.csv \
  --partition /tmp/koi-eval-raw/replay/partition.jsonl \
  --snapshots /tmp/koi-eval-raw/replay/snapshots.jsonl \
  --thresholds eval/thresholds.json \
  --replay-summary /tmp/koi-eval-raw/replay/summary.json \
  --latency /tmp/koi-eval-raw/replay/latency.json \
  --manifest eval/manifest.json \
  --split holdout \
  --out /tmp/koi-eval-raw/score.json
```

The scorer prints the partition-relative precision/recall/F1/false-merge
numbers, every failed gate, and the verdict. `score.json` records the
thresholds SHA-256, the split counts, per-stratum metrics and all gate results.

## Out of scope for this acceptance

- Any policy change (dedupe, boilerplate, timeline): Phase 2.
- Fleet-level behavior: one machine, one user, one capture round.
- Real-world browsing distribution: pages are generated locally.
- Model quality for chronicles, wiki or chat: not measured here.
