# Disputed title-stamp family adjudication

You are a second independent adjudicator. A labeler saw only flattened text and
could not tell whether a changing line was browser chrome or page body text.
You have the raw UIA node list for each frame. Decide from the node provenance.

Inputs in this directory only:

- `pairs.jsonl` — 21 unlabeled pairs
- `raw-nodes.jsonl` — raw UIA nodes for every frame in those pairs
- `LABEL-TEMPLATE.csv` — fill `pair_id,label`

Do not read policy, scores, prior labels, strata, other packets, source code or
replay output.

## Decision rule

For each pair, find the changed lines in `content.diff`. For each changed line,
find which raw node produced it. The raw node list has `controlType`, `name`,
`value` and `depth`.

- A line that comes from the top-level `Window` or `Pane` name, a
  `Document` control's `name`/`value` pair, or a window-title/memory/status
  readout is browser chrome. It does not represent page content.
- A line that comes from page body controls, text nodes, list items, form
  fields, or other in-page content is content.
- If every changed line is chrome, label `SAME_MOMENT`.
- If any changed line is page content, label `DIFFERENT_MOMENT`.
- Use `UNCERTAIN` only if the raw nodes cannot establish provenance.

Note: the flattened line `"<document name>: <url>"` is the Chromium Document
accessible name plus value, not a body header, when the raw nodes show a
`Document` control with that name and value.

Output the filled CSV and `ADJUDICATION-NOTES.md` with per-pair provenance
(for example: line 12 comes from Document control name/value; line 0 from
Window name; line 17 from a memory-readout Text control). Do not edit the
packet. Do not commit or publish. Report counts and any pair still ambiguous.
