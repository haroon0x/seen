# Pair packet schema

This directory is the unlabeled pair packet for the Koi capture-identity
evaluation. It contains 450 same-surface candidate frame pairs taken from a
locally generated capture corpus. The pairs are **not labeled** here.

| File | Purpose |
| --- | --- |
| `pairs.jsonl` | One JSON object per line, one candidate pair per line |
| `LABEL-TEMPLATE.csv` | `pair_id,label` rows to fill in, one per pair |
| `SCHEMA.md` | This file |
| `LABEL-INSTRUCTIONS.md` | Labeling rules the independent labeler follows |
| `STRATA.md` | **Overseer only.** Mapping from opaque stratum codes to volatility types. Do not give it to the labeler before labels are frozen |

`eval/manifest.json` holds the redacted corpus manifest (frame and pair counts,
surface names, capture statistics) and never carries page text, raw UIA trees,
process ids or absolute paths.

## How the pairs were selected

- The corpus has ten surfaces (one local page per surface, one surface per
  volatility type) and 110 raw frames. All nine single-visit surfaces have ten
  frames; the repeat-visit surface has twenty frames across two visits.
- Every pair is within one surface, older frame first, newer frame second.
- For a ten-frame surface all 45 combinations are included. The repeat-visit
  surface has 190 possible combinations; a deterministic visit-aware sample of
  45 keeps ten within each visit and the rest cross-visit. Pairs are then
  shuffled with a fixed seed and given ids `p0001`.. so opaque stratum codes do
  not cluster.
- `deltaSeconds` is always `frameB.capturedAt - frameA.capturedAt`.

## Pair object fields

| Field | Meaning |
| --- | --- |
| `pairId` | Stable id, `pNNNN`, used as the join key for labels |
| `stratum` | Opaque volatility group (`s01`..`s10`). The mapping is withheld from the labeler on purpose |
| `surface` | `surfaceKey`, `app` and `domain`. Koi's surface key is `app|domain` |
| `pageHint` | Page route name only (`timer`, `chat`, ...), no query strings |
| `frameA`, `frameB` | See below |
| `deltaSeconds` | Seconds between the two captures, from the frame clocks |
| `sameVisit` | Whether both frames come from the same browser launch |
| `content.equal` | The two normalized frame contents are byte-identical |
| `content.hashEqual` | The two contents hash equal (redundant with `equal`, kept explicit) |
| `content.changedLineCount` | Number of line positions that differ (capped sample in `diff`) |
| `content.excerptA`, `excerptB` | First 200 characters of each normalized frame content, redacted |
| `content.diff` | Up to 6 differing line positions: `{line, a, b}` where `null` means the line is missing on that side. Lines are redacted and capped at 160 characters |

### Frame objects

| Field | Meaning |
| --- | --- |
| `corpusIndex` | Position of the frame in the local corpus file (used to join to the replay partition during scoring) |
| `frameId` | Raw journal row id, stable for the capture |
| `capturedAt`, `capturedAtIso` | Frozen capture time (UTC) |
| `windowTitle` | Captured window title, capped at 100 characters |
| `url` | Captured URL, capped at 120 characters. The agent infers `https` when the browser hides the scheme |
| `focusName`, `focusRole` | Focused control inside the captured window, capped at 80 characters |
| `contentLength`, `lineCount` | Size of the normalized frame content |

## Redaction and privacy

All content comes from local pages generated for the evaluation; no private
screen text was captured. On top of that:

- every excerpt, title, URL, focus name and diff line is run through the
  product's secret-redaction rule bank (`src/memory/redact.ts`), so tokens,
  keys and credential-shaped strings become `[REDACTED:<type>]`;
- absolute Windows, WSL and POSIX paths are replaced by `[PATH]`;
- every string is truncated to the caps above;
- raw UIA node trees, component metadata, process ids, window handles and full
  bodies stay in the local temp corpus and are never committed.

The labeler reads `pairs.jsonl` and `LABEL-INSTRUCTIONS.md` only.
