# Labeler packet note

This directory is a sanitized copy of the blind pair packet. The original packet
contains overseer-only stratum metadata and page domains. Those fields were
removed here, and `sNN.seen.eval.localhost` strings were rewritten to
`eval.local` so the labeler cannot decode the stratum from the packet.

Pair ids and content excerpts are unchanged. The independent labeler reads only
this directory.

- `pairs.jsonl` — 322 unlabeled pairs
- `LABEL-TEMPLATE.csv` — empty labels, 322 rows
- `SCHEMA.md`, `LABEL-INSTRUCTIONS.md`

Output remains `LABEL-TEMPLATE.csv`, `LABEL-NOTES.md` and an optional
`labels.jsonl` in this directory.
