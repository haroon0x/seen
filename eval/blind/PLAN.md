# Phase 3b blind validation plan (overseer only)

Status: **BLIND PACKET READY — NO LABELS EXIST AS OF THIS FILE**
Written: 2026-11-27, before any Phase 3b label was produced or seen.
Policy freeze commit: `bb42352`
Protocol: `phase1-capture-identity-v1` (thresholds unchanged, see below)

This round exists because the Phase 3 fix was designed after seeing the old
holdout failures and the old holdout gave perfect post-fix numbers. Those
numbers are a validation re-score, not a blind test. This corpus is a new
capture round with new pages and new text, captured after the policy freeze.

Nothing in this plan or the packet was adjusted after seeing labels, because no
labels exist yet. The overseer must verify the frozen hashes below before
spawning the independent labeler and before scoring.

## What is frozen

| Artifact | Value |
| --- | --- |
| Policy freeze commit | `bb42352` |
| Corpus frames file | `/tmp/koi-blind/corpus.frames.jsonl` (local) |
| Corpus SHA-256 | `c59c46c2bb8d695ba0dd9dc468fc01fc08d4db6bd4322ad8ae140ce3a767b47e` |
| Raw journal SHA-256 | `49c5c3d8b073049ff1a6124b132ce6eacc55876fc89a368798bbd72fee42b303` |
| Frames / surfaces / browsers | 106 / 15 / brave, chrome, msedge |
| Capture mode | `offscreen-no-activation-uia` (off-screen, no activation) |
| Pair packet | `eval/blind/pairs/pairs.jsonl` |
| Packet SHA-256 | `ab79252005116cdfe4923074dae827dbab2c2ca49e308d7a635f940e30bb4fdb` |
| Pairs | 322 total, 193 non-trivial (60%), 129 identical |
| Label template | `eval/blind/pairs/LABEL-TEMPLATE.csv` (322 rows) |
| Replay partition | `eval/blind/replay/partition.jsonl` |
| Partition SHA-256 | `3438c2ffd6505604fa5336d3671cb1c8509cc0af6c38d68128f287015d67e351` |
| Thresholds file | `eval/thresholds.json`, SHA-256 `05741cb1bdc7965716e1c84ca1d3ee4146b59e38f6ac4dbfea5476939767e7ed` |
| Seed (pair shuffle + stratified split contract) | packet seed `20261128`, split seed `20261127` from thresholds |

The labeler packet contains no labels, no stratum names and no score. Surface
ids, hosts, routes and titles are neutral (`Workspace Ledger A` ... `O`).
Opaque stratum codes are scrambled and their mapping is only in
`eval/blind/pairs/STRATA-OVERSEER.md`.

## Why this policy build is admissible

The narrowed chrome rule (freeze commit `bb42352`) does not
strip ordinary body lines. It removes a title-bar/tab-memory/document-name line
only when the line prefix's title stem matches the captured window/document
title stem. Lookalike content lines such as `Reference: https://example.com/a`
or `Status - Brave` are kept in identity content and split rows when they
change; tests in `tests/chrome-line-scope.test.ts` and
`tests/title-chrome.test.ts` cover both directions, and the conformance fixture
`eval/conformance/` was regenerated intentionally in the freeze commit
(partition SHA `efe2e2dc...`).

Flake status: `bun test` was run 25 times before the blind tooling landed and
10 more times on the final tree, 35/35 runs 252 pass / 0 fail, exit 0. Log at
`/tmp/flake-final.log` (local). The earlier 242 pass / 1 fail observation is
consistent with running the suite between a policy edit and the intentional
conformance-fixture regeneration, which is a transient expected-partition
mismatch rather than a flaky test; no test was flaky in 35 consecutive runs.

## Corpus

- Fresh capture round: new local pages in `src/eval/blind-pages-server.ts`, new
  prose, new titles. No Phase 1 frame or page text is reused.
- Capture driver: `src/eval/blind-capture.ts` (real Windows UIA agent, journal
  only, no daemon, no live DB; browser windows launched off-screen and never
  activated).
- A few surfaces were re-captured while fixing page behaviors before the packet
  was built (timer line insertion/removal, counter copy). The hashes above are
  the final corpus; the packet was built only from that final corpus.

## Pairs

322 same-surface pairs, all within one surface, earlier frame
first. 193 are non-trivial by raw normalized content
(`content.equal == false` or `changedLineCount > 0`); 129
are identical frames from the static/focus-only/repeated-visit surfaces. The
raw-content definition counts browser chrome lines, so some non-trivial pairs
will still be same-moment labels (timer, counter, title race).

Stratum counts (overseer only; the labeler sees only the opaque code):

| Code | Stratum | Pairs | Frames |
| --- | --- | --- | --- |
| `s01` | timer-insertion-removal | 21 | 7 |
| `s02` | url-lookalike | 21 | 7 |
| `s03` | table-form-value | 21 | 7 |
| `s04` | article-paragraph | 21 | 7 |
| `s05` | numeric-substantive | 21 | 7 |
| `s06` | repeated-visit-identical | 28 | 8 |
| `s07` | focus-only | 21 | 7 |
| `s08` | code-line | 21 | 7 |
| `s09` | title-stamp-race | 21 | 7 |
| `s10` | same-title-different-body | 21 | 7 |
| `s11` | chat-append | 21 | 7 |
| `s12` | browser-suffix-lookalike | 21 | 7 |
| `s13` | long-page | 21 | 7 |
| `s14` | counter-change | 21 | 7 |
| `s15` | chat-edit | 21 | 7 |

Required strata are present: title-stamp race, URL-lookalike content change,
browser-suffix lookalike content, numeric substantive change, timer
insertion/removal, counter change, focus-only, article paragraph change, chat
append, chat edit, table/form value change, code line change,
same-title-different-body, repeated visit identical, long page.

## Pre-registered thresholds (copied unchanged from eval/thresholds.json)

SHA-256 of the thresholds file is unchanged from Phase 1/3:
`05741cb1bdc7965716e1c84ca1d3ee4146b59e38f6ac4dbfea5476939767e7ed`.

```json
{
  "version": 1,
  "protocol": "phase1-capture-identity-v1",
  "frozenAt": "2026-11-27T10:50:00Z",
  "status": "PRE_REGISTERED_BEFORE_LABELS",
  "labelsAuthoritative": true,
  "split": {
    "trainFraction": 0.7,
    "seed": 20261127,
    "gateOn": "holdout"
  },
  "bootstrap": {
    "resamples": 10000,
    "seed": 20261127,
    "confidence": 0.95
  },
  "gates": {
    "pairwise_merge_precision": {
      "label": "Pairwise merge precision (of pairs the policy puts in one snapshot, the share labeled same moment)",
      "direction": "higher",
      "point": 0.93,
      "ciLower": 0.85
    },
    "pairwise_merge_recall": {
      "label": "Pairwise merge recall (of pairs labeled same moment, the share the policy puts in one snapshot)",
      "direction": "higher",
      "point": 0.8,
      "ciLower": 0.72
    },
    "pairwise_merge_f1": {
      "label": "Harmonic mean of pairwise merge precision and recall",
      "direction": "higher",
      "point": 0.86,
      "ciLower": 0.78
    },
    "false_merge_rate": {
      "label": "Share of pairs labeled different moment that the policy wrongly puts in one snapshot",
      "direction": "lower",
      "point": 0.05,
      "ciUpper": 0.1
    },
    "content_retention_rate": {
      "label": "Share of substantive changed lines from distinct-moment pairs still present in the stored body of their own snapshot",
      "direction": "higher",
      "point": 0.98
    },
    "duplicate_row_rate": {
      "label": "Exact duplicate rows per screen snapshot in the replay database (duplicate rows / screen rows)",
      "direction": "lower",
      "point": 0.01
    },
    "self_capture_rate": {
      "label": "Koi UI rows as a share of replayed snapshots",
      "direction": "lower",
      "point": 0.0
    },
    "timeline_hour_accuracy": {
      "label": "Share of accepted frames credited to the activity hour of their frozen capture clock",
      "direction": "higher",
      "point": 0.99
    },
    "ingest_latency_p95_ms": {
      "label": "p95 wall time of one ingestFrame call during replay",
      "direction": "lower",
      "point": 50
    },
    "agent_uia_walk_p95_ms": {
      "label": "p95 UIA tree walk duration measured by the Windows capture agent",
      "direction": "lower",
      "point": 1500
    }
  },
  "stratumGates": {
    "timer-only": {
      "metric": "recall",
      "min": 0.9,
      "label": "Timer-only pairs must merge as one moment"
    },
    "counter-only": {
      "metric": "recall",
      "min": 0.9,
      "label": "Counter-only pairs must merge as one moment"
    },
    "title-chrome-only": {
      "metric": "recall",
      "min": 0.8,
      "label": "Window-title and chrome-only pairs must merge as one moment"
    },
    "focus-only": {
      "metric": "recall",
      "min": 0.9,
      "label": "Focus-only pairs must merge as one moment"
    },
    "substantive-body": {
      "metric": "falseMergeRate",
      "max": 0.02,
      "label": "Substantive paragraph changes must not merge"
    },
    "chat-change": {
      "metric": "falseMergeRate",
      "max": 0.02,
      "label": "Changed chat messages must not merge"
    }
  },
  "verdictPolicy": {
    "minLabeledPairs": 400,
    "maxUncertainFraction": 0.1
  },
  "notes": [
    "All thresholds were fixed and committed before any real pair was labeled; the Phase 1 corpus was measured only for descriptive system metrics (latency, walk time, duplicate and self-capture counts).",
    "Point gates apply to the holdout split. CI bounds apply to the 95% percentile bootstrap interval computed by src/eval/score.ts with the seed above.",
    "For lower-is-better metrics the CI gate uses the upper bound of the interval.",
    "Labels are authoritative ground truth. A model, heuristic or policy decision never overrides a label.",
    "Changing this file after labeling starts requires a protocol amendment in eval/ACCEPTANCE.md naming the reviewer and the reason; the scored build must state which revision it used."
  ]
}
```

The scorer uses the same 70/30 stratified train/holdout split contract
(`trainFraction 0.7`, `seed 20261127`, gate on holdout) and the same bootstrap
settings. Do not change thresholds, split or packets after labels exist.

## Exact commands

```sh
cd <repo root>

# 0. verify the packet and corpus hashes against this plan (the corpus is local)
sha256sum /tmp/koi-blind/corpus.frames.jsonl /tmp/koi-blind/journal/raw-frames.jsonl
sha256sum eval/blind/pairs/pairs.jsonl
sha256sum eval/blind/replay/partition.jsonl
sha256sum eval/thresholds.json
git rev-parse bb42352   # policy freeze commit

# 1. replay the blind corpus under the frozen policy (already run; regenerate to verify)
bun src/eval/replay.ts --journal /tmp/koi-blind/corpus.frames.jsonl --out /tmp/koi-blind/replay-verify
cmp eval/blind/replay/partition.jsonl /tmp/koi-blind/replay-verify/partition.jsonl && echo PARTITION_MATCH

# 2. labeler fills eval/blind/pairs/LABEL-TEMPLATE.csv (independent labeler only)

# 3. overseer freezes label hashes, then scores the holdout
bun src/eval/score.ts \
  --pairs eval/blind/pairs/pairs.jsonl \
  --labels <labeled.csv> \
  --partition /tmp/koi-blind/replay/partition.jsonl \
  --snapshots /tmp/koi-blind/replay/snapshots.jsonl \
  --thresholds eval/thresholds.json \
  --replay-summary /tmp/koi-blind/replay/summary.json \
  --latency /tmp/koi-blind/replay/latency.json \
  --manifest eval/blind/MANIFEST.json \
  --split holdout \
  --out /tmp/koi-blind/score.json
```

The accepted-policy replay (policy at `bb42352`) produced the
committed partition: 106 frames -> 29 snapshots (29 inserted,
77 updated, 0 ignored), duplicate rows 0, self-captured 0, timeline hour
accuracy 1.0, ingest p95 3.24 ms, recorded-frame mismatches 0. Partition
SHA-256 `3438c2ffd6505604fa5336d3671cb1c8509cc0af6c38d68128f287015d67e351`.

No labels were created, read, inferred or scored for this round. The scorer was
not run.

## Handoff

The independent labeler receives only:

- `eval/blind/pairs/pairs.jsonl`
- `eval/blind/pairs/SCHEMA.md`
- `eval/blind/pairs/LABEL-INSTRUCTIONS.md`
- `eval/blind/pairs/LABEL-TEMPLATE.csv` (to fill)

The labeler must not read `STRATA-OVERSEER.md`, this plan, `BUILD.json`,
`MANIFEST.json`, the replay output, the raw corpus, `eval/thresholds.json`,
`eval/ACCEPTANCE.md` or policy source before labels are frozen.

Overseer checklist after labeling:

1. Verify the label file covers all 322 pair ids exactly once.
2. Freeze label hashes before scoring (and before sharing labels with anyone).
3. Verify the hashes in this plan are unchanged.
4. Run the scorer on the holdout split above; report overall and non-trivial
   subset metrics separately.
5. Do not tune thresholds or policy on this round. A failure is a finding.
