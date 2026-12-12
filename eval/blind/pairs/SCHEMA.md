# Blind packet schema (Phase 3b)

This directory is a **blind** unlabeled pair packet from a fresh capture round.
It is not a re-scored Phase 1 packet: new pages, new text, new frames.

| File | Purpose |
| --- | --- |
| `pairs.jsonl` | One JSON object per line, one candidate pair per line |
| `LABEL-TEMPLATE.csv` | `pair_id,label` rows to fill in |
| `SCHEMA.md` | This file |
| `LABEL-INSTRUCTIONS.md` | Labeling rules |

Surface names, surface ids, page routes and window titles are deliberately
neutral (letters and numbers only). A separate overseer file maps opaque
stratum codes to volatility types; the labeler does not receive it, and the
pair records never contain a stratum name or a label.

## Pair object fields

| Field | Meaning |
| --- | --- |
| `pairId` | Stable id, `pNNNN`, join key for labels |
| `stratum` | Opaque group code (`sNN`). Order and numbering are scrambled and meaningless to the labeler |
| `surfaceKey` / `app` / `domain` | Koi surface identity (`app|domain`); domain is neutral |
| `pageHint` | Route name only, neutral |
| `frameA`, `frameB` | See below; `frameA` is always the earlier capture |
| `deltaSeconds` | `frameB.capturedAt - frameA.capturedAt` |
| `sameVisit` | Both frames come from the same browser launch |
| `content.equal` | Normalized frame contents are byte-identical |
| `content.hashEqual` | Contents hash equal |
| `content.changedLineCount` | Number of differing line positions |
| `content.excerptA`, `excerptB` | First 200 chars of each normalized frame content, redacted |
| `content.diff` | Up to 6 differing line positions `{line, a, b}`; `null` means the line is missing on that side. Redacted, 160-char cap |

Frame fields: `corpusIndex`, `frameId`, `capturedAt`/`capturedAtIso`,
`windowTitle`, `url`, `focusName`, `focusRole`, `contentLength`, `lineCount`.

## Redaction and privacy

All page text is generated locally for the evaluation; no private screen
content is involved. Excerpts, titles, URLs, focus names and diff lines are run
through the product's secret-redaction rule bank and a path scrubber, then
truncated. Raw UIA trees, process ids, window handles and full frame bodies are
not in this packet.

The independent labeler reads only `pairs.jsonl`, `SCHEMA.md`,
`LABEL-INSTRUCTIONS.md` and fills `LABEL-TEMPLATE.csv`. It must not read
`STRATA-OVERSEER.md`, `PLAN.md`, `BUILD.json`, `MANIFEST.json`, replay output or
policy source before labels are frozen.
