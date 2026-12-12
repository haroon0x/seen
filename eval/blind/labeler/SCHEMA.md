# Sanitized labeler packet schema

This is the labeler-facing copy of the blind pair packet. It is deliberately
missing the overseer-only fields. The scoring packet keeps them; pair ids are
the join key.

## Top-level fields

| Field | Meaning |
| --- | --- |
| `pairId` | Stable id, `p0001`..`p0322` |
| `app` | Process that produced both frames |
| `pageHint` | Neutral page name, not a label or stratum |
| `sameVisit` | Whether both frames belong to one visit |
| `deltaSeconds` | Seconds between captures |
| `frameA`, `frameB` | Capture metadata |
| `content` | Redacted excerpt and line-diff view |

## Frame fields

| Field | Meaning |
| --- | --- |
| `corpusIndex` | Position in the capture round |
| `frameId` | Raw frame id |
| `capturedAt`, `capturedAtIso` | Unix seconds and UTC timestamp |
| `windowTitle` | Window title at capture |
| `focusName`, `focusRole` | Focused control |
| `contentLength`, `lineCount` | Size of the normalized text |

## Content fields

| Field | Meaning |
| --- | --- |
| `equal` | Normalized content byte-identical |
| `hashEqual` | Content hash identical |
| `changedLineCount` | Number of line positions that differ |
| `excerptA`, `excerptB` | First 200 characters of each frame |
| `diff` | Up to six changed lines, each capped at 160 characters |

There is no `stratum`, `surfaceKey`, `domain` or `url` field in this packet.
Domain strings in excerpts were rewritten to `eval.local`. Do not try to
reconstruct the capture surfaces or any grouping.

The packet has no labels. The scoring packet and the stratum mapping are not
part of this directory.
