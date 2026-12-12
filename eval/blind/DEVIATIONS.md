# Blind protocol deviations

This file records every deviation from `eval/blind/PLAN.md`. The plan itself was
written before labels and was not silently edited.

1. **Sanitized labeler packet.** The original `eval/blind/pairs/pairs.jsonl`
   contained `stratum`, `surfaceKey`, `domain` and frame `url` fields, and the
   page domains were named `sNN.seen.eval.localhost`. That leaked the stratum to
   a labeler. Oversight created `eval/blind/labeler/` with those fields removed,
   domains rewritten to `eval.local`, and pair ids preserved. The source and
   sanitized hashes are in `eval/blind/labeler/SANITIZE.json`. No labeler saw
   the original packet.
2. **Raw-provenance adjudication after labels.** The labeler could not decide a
   title-stamp family from flattened text. A second independent adjudicator with
   raw UIA node trees resolved all 21 pairs as chrome-only. The original labels
   remain frozen. `LABEL-TEMPLATE-ADJUDICATED.csv` and
   `LABEL-ADJUDICATION-FREEZE.json` record the overlay.
3. **Sample size.** The frozen protocol requires 400 labeled pairs. The Phase 3b
   capture round yielded 322 pairs, 322 labeled. The threshold was not changed.
   The scorer's verdict is INCOMPLETE.
4. **Stratum gate names.** The frozen thresholds use the Phase 1 gate names. The
   blind manifest uses more specific stratum names. Five stratum gates are
   therefore reported missing. Manual analog results are in
   `eval/blind/BLIND-RESULTS.md`; no threshold was changed.
5. **Protocol status.** The blind result is not a clean PASS. It is a strong
   diagnostic that contains no observed false merge or false split after raw
   provenance adjudication, plus an explicit list of what a clean pass would
   require.
