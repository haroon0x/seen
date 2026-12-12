# Phase 3b blind validation result

Status: **CONDITIONAL. Error metrics pass after a documented label
adjudication, but the pre-registered verdict is INCOMPLETE because the blind
packet is under the frozen minimum size and its stratum names do not match the
frozen gate names. Do not report a clean PASS.**

Protocol: `blind-adversarial-v1`, policy freeze `bb42352`, thresholds copied
unchanged from `eval/thresholds.json` (SHA-256
`05741cb1bdc7965716e1c84ca1d3ee4146b59e38f6ac4dbfea5476939767e7ed`).

## Blind set

| Artifact | Value |
| --- | --- |
| Raw corpus | 106 frames, 15 surfaces, 3 browser processes, new pages |
| Corpus SHA-256 | `c59c46c2bb8d695ba0dd9dc468fc01fc08d4db6bd4322ad8ae140ce3a767b47e` |
| Pair packet | 322 pairs, 193 non-trivial, 129 byte-identical |
| Packet SHA-256 | `ab79252005116cdfe4923074dae827dbab2c2ca49e308d7a635f940e30bb4fdb` |
| Labeler packet | sanitized copy; stratum/surface/domain/url removed before labeling |
| Replay partition | `3438c2ffd6505604fa5336d3671cb1c8509cc0af6c38d68128f287015d67e351` |
| Holdout | 107 pairs; 215 train, 107 gate, 70/30 stratified |

The labeler saw only the sanitized packet. The demo packet leaked `stratum`
and `sNN.seen.eval.localhost` domains; this was found by oversight before
labeling, so `eval/blind/labeler/` was created and frozen. No labeler saw the
leaking packet.

## Labels and adjudication

| Version | SAME | DIFFERENT | UNCERTAIN | Total |
| --- | ---: | ---: | ---: | ---: |
| Original independent labels | 188 | 128 | 6 | 322 |
| Adjudicated overlay | 209 | 113 | 0 | 322 |

The original labeler flagged one family as systematically ambiguous. It had
only flattened text, where Chromium's Document accessible name appears as
`"<document title>: <url>"`, indistinguishable from a page body header. It
labeled 15 of those pairs DIFFERENT at confidence 3 and 6 UNCERTAIN.

A second independent adjudicator received the raw UIA node trees for that
family, without labels, policy, scores or strata. It reconstructed every frame's
line list from nodes and matched every changed line to a control. In every one
of the 21 disputed pairs, the changed lines were only:

- `Window` depth 0, window title
- `Pane` depth 1, second title stamp
- `Document` depth 7, accessible name plus URL
- `TabItem` depth 8, memory/status readout

The page-body `Text` nodes were byte-identical in every pair. All 21 labels are
therefore `SAME_MOMENT`, not `DIFFERENT_MOMENT`. The original labels remain
frozen; `LABEL-TEMPLATE-ADJUDICATED.csv` is a documented overlay with
`LABEL-ADJUDICATION-FREEZE.json` recording both hashes.

## Scores

Original labels, blind holdout:

| Metric | Value |
| --- | --- |
| Pairs | 107 (106 labeled, 1 UNCERTAIN) |
| Precision | 0.9104 |
| Recall | 1.000 |
| F1 | 0.9531 |
| False-merge rate | 0.1333 |
| False merges | 6, all disputed title-stamp pairs |
| False splits | 0 |

Adjudicated labels, blind holdout:

| Metric | Value |
| --- | --- |
| Pairs | 107 |
| Precision | 1.000 |
| Recall | 1.000 |
| F1 | 1.000 |
| False-merge rate | 0.000 |
| False splits | 0 |
| Non-trivial subset | 66 pairs, all correct |
| Content retention | 0.9804 |
| Duplicate-row rate | 0.000 |
| Self-capture rate | 0.000 |
| Timeline hour accuracy | 1.000 |
| Ingest latency p95 | 2.4 ms |
| UIA walk p95 | 692 ms |

Every false merge in the original score was in the disputed title-stamp
family. After raw-provenance adjudication, no false merge and no false split
remains on the blind holdout. The browser-suffix lookalike, URL-lookalike,
numeric-substantive, code-line, table/form, article, chat-append and chat-edit
families all scored with zero false merges.

## Why this is not a clean PASS

1. **Sample size.** The frozen threshold requires at least 400 labeled pairs.
   The blind packet has 322 and only 107 holdout pairs. A 322-pair capture round
   cannot satisfy a 400-pair minimum without a new capture round. The threshold
   was not changed.
2. **Stratum-gate names.** The frozen thresholds name six strata
   (`timer-only`, `counter-only`, `title-chrome-only`, `focus-only`,
   `substantive-body`, `chat-change`). The blind manifest uses more specific
   names (`timer-insertion-removal`, `counter-change`, `title-stamp-race`,
   `article-paragraph`, `chat-append`, `chat-edit`, ...). The scorer reports
   those gates as missing. A manual analog check gives:
   - timer 7/7 recall 1.0
   - counter 7/7 recall 1.0
   - title 7/7 recall 1.0 after adjudication
   - focus 7/7 recall 1.0
   - substantive body 0/7 false merge 0.0
   - chat append/edit 0/14 false merge 0.0
3. **Label correction after label freeze.** The adjudicated overlay was created
   after the original blind labels, because the packet could not resolve a
   chrome-versus-content ambiguity from flattened text alone. It was made from
   raw UIA provenance by a separate adjudicator, but it is still a protocol
   deviation. The raw packet, original labels and overlay are all committed.

## Verdict

The accepted policy `bb42352` has **no observed false merges or false splits on
the adjudicated blind set**. The pre-registered blind protocol is
**INCOMPLETE**, so the result is a strong diagnostic, not a clean generalization
pass. Live canary can be run as an operational check, but it must not be
described as validation of the frozen protocol.

## Next round, if we want a clean pass

- Capture a new round with at least 400 labeled pairs, preferably 500.
- Include raw node provenance for any pair whose changed line could be
  chrome-versus-content ambiguous.
- Use the frozen gate stratum names or a pre-registered alias file.
- Run the labeler and scorer before any policy change.
- Do not adjudicate after scoring unless the reason is raw-provenance and the
  deviation is documented in advance.

## Reproduce

```sh
bun src/eval/replay.ts --journal /tmp/koi-blind/corpus.frames.jsonl --out /tmp/koi-blind/replay-overseer
bun src/eval/score.ts \
  --pairs eval/blind/pairs/pairs.jsonl \
  --labels eval/blind/labeler/LABEL-TEMPLATE-ADJUDICATED.csv \
  --partition /tmp/koi-blind/replay-overseer/partition.jsonl \
  --snapshots /tmp/koi-blind/replay-overseer/snapshots.jsonl \
  --thresholds eval/thresholds.json \
  --replay-summary /tmp/koi-blind/replay-overseer/summary.json \
  --latency /tmp/koi-blind/replay-overseer/latency.json \
  --manifest eval/blind/MANIFEST.json --split holdout \
  --out /tmp/koi-blind/score-adjudicated.json
```
