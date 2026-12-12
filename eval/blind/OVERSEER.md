# Overseer note: sanitized labeler packet

The Phase 3b packet in `eval/blind/pairs/pairs.jsonl` contains overseer-only
`stratum` metadata in the pair records and in the page domains. That leaks the
stratum to an independent labeler.

The labeler receives `eval/blind/labeler/` instead:

- `pairs.jsonl` is a sanitized copy with `stratum`, `surfaceKey`, `domain`,
  `frameA.url` and `frameB.url` removed.
- Domain strings were rewritten to `eval.local`.
- Pair content excerpts and diffs are otherwise unchanged.
- Pair ids match the scoring packet.
- `SANITIZE.json` records the source and sanitized hashes.

The scoring packet remains `eval/blind/pairs/pairs.jsonl`. The labeler output
lives in `eval/blind/labeler/` and is joined by `pairId`.

This sanitization happened before the labeler was spawned. It is a protocol
correction, not a packet change.
