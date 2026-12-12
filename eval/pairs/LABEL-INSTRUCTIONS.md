# Labeling instructions

You are labeling candidate frame pairs for a screen-memory product. Do not
label anything until you have read this file and `SCHEMA.md`.

## What you are deciding

Koi captures the foreground window every few seconds and decides which captures
are **one memory row** (a snapshot) and which are **different moments**. Each
pair below is two captures of the same surface.

For every pair, answer one question:

> Are these two frames the same moment, or different moments?

## Labels

Fill the `label` column of `LABEL-TEMPLATE.csv` with exactly one of:

- `SAME_MOMENT`
- `DIFFERENT_MOMENT`
- `UNCERTAIN`

### SAME_MOMENT

The two frames show the same page or task state and the same substantive
content. Differences are limited to volatile chrome that carries no memory:

- clocks, timers and elapsed-time counters;
- view counts, render counts, unread badges and other numeric counters;
- window titles, tab titles, memory-usage or status readouts;
- focus, caret, hover or selection movement;
- the same page opened again with nothing substantive changed.

The time between captures does not decide this on its own. A timer that changed
by 8 seconds is still the same moment. A page reopened two minutes later with
identical substantive content is still the same moment.

### DIFFERENT_MOMENT

The substantive visible content changed. Examples:

- an article, paragraph or document body changed, even by one long sentence;
- a chat or message list gained a message, lost one, or a message changed;
- a list of items, a table, or a form's visible values changed;
- the content shown is about a different topic, task or document.

Short differences are not automatically SAME_MOMENT. Use the diff: if the
changed text is a real sentence, a message, an item or a value a person would
remember, it is a different moment.

### UNCERTAIN

Use only when the packet genuinely does not let you decide, for example a
diff that is redacted or truncated in a way that hides the changed content.
Do not use UNCERTAIN to avoid a judgment call.

## Rules

1. **Work only from the packet.** Read `pairs.jsonl` and this file. Do not read
   `eval/pairs/STRATA.md`, `eval/ACCEPTANCE.md`, `docs/EVAL-PLAN.md`, the replay
   output, or the product's source code before your labels are frozen. The
   stratum code is deliberately opaque; do not try to decode it.
2. **Do not infer labels from the product's behavior.** You are the ground
   truth for this measurement, not a predictor of what Koi currently does.
3. **Do not use pair order.** `pairId` order is shuffled and has no meaning.
4. **Judge each pair independently.** Two pairs may share a frame; label both.
5. **Label every pair.** The template has one row per pair; no blanks.
6. **Do not edit the packet.** `pairs.jsonl` is read-only input for you.
7. If you believe a pair is mis-sampled (for example the surfaces differ),
   label it `UNCERTAIN` and say so in the handoff message, not in the packet.

## Output and handoff

- Fill `LABEL-TEMPLATE.csv` in place (keep exactly the columns
  `pair_id,label`).
- Report: pair count, label counts, number of UNCERTAIN pairs and why, and any
  pairs you found confusing.
- Keep the labeled file in place for the overseer. Do not share labels with the
  policy owner before the overseer freezes the score.
