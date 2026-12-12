# What building and running Seen taught us

A founder-readable record of the capture loop and the memory pipeline. Written
from a live Windows capture session on one machine, plus a clean isolated run.
No captured page text is reproduced. Numbers are point-in-time.

**Setup.** Windows UI Automation agent, local daemon in WSL, OpenCode Go models,
one user, one laptop. The loop ran for about 35 minutes across a few restarts.

**What the live store looked like after the run.**

| Metric | Value |
|---|---|
| Screen frames | 56 |
| Screen sightings | 155 |
| Chat folds excluded from screen time | 4 |
| Largest accepted frame | 30,347 chars |
| Exact duplicate groups created after the fix | 0 |
| Duplicate groups left from before the fix | 4 |
| Learned chrome fragments | 1,044 |
| Learned fragments over 80 chars after the fix | 0 |

## The first run, in order

1. **The agent worked on the first try.** UIA text, app, window title, URL,
   focused control and ancestor path all arrived over authenticated loopback.
   No pixels were sent.
2. **The first capture leaked a URL-token.** The browser address bar was part of
   the accessibility text and contained a query token. Redaction ran on the body
   but the separate `url` column was not redacted yet. Fixed by redacting the URL
   field with the same rule bank.
3. **Frames were large.** 15 to 31 KB of text for a busy browser window. This is
   fine for SQLite, but it means dedupe is not optional. Every 8 seconds of a
   static screen must not become a new row.
4. **Dedupe looked right and was not.** Two rows had identical stripped text and
   different hashes. The only difference was a window title line changing from
   `Memory usage 95.2 MB` to `96.1 MB`.
5. **Focus movement split rows.** Moving from the page body to the address bar
   changed the focused-element breadcrumb. Because focus was in the hash, the
   same page became a second frame.
6. **Boilerplate learned the wrong things.** It was trained on every sighting,
   including repeated sightings of one idle screen. It accepted lines up to 400
   characters. A paragraph on a page that stayed open was learned as "chrome"
   and stripped. The live store had 338 learned fragments over 80 characters.
7. **Seen captured its own UI.** The Seen web UI was open in Brave. The agent's
   blacklist matched process names, so `brave` was allowed, and the Seen UI went
   into memory. The chat fold then showed up as "right now" on the Today page.
8. **Time did not add up.** The first sighting credited eight seconds to the time
   ledger but stored zero seconds on the frame. The timeline showed no time
   while the report showed tracked time.
9. **Only one capture loop can run.** A second loop exited with "another instance
   is already running". That is the right behavior. It also means restarts and
   install/run duplicates must be handled by the product, not by users.
10. **The loop survives daemon restarts.** It logged errors while the daemon was
    down and resumed. No frame crashed the agent.

## What changed

| Problem | Root cause | Change | Evidence |
|---|---|---|---|
| Duplicate rows with identical body | Hash taken over the raw tree, including volatile window-title chrome | Strip window and tab title lines before hashing; hash the stored text | Title-only duplicate disappeared |
| Duplicate rows after focus moves | Focus breadcrumb in the hash | Remove focus from identity; update the focus breadcrumb on re-sighting | Focus-only test now merges |
| Boilerplate overfits idle screens | Learning counted every sighting | Learn only from distinct inserted frames | `boilerplate_meta.frames` now counts unique frames |
| Paragraphs learned as chrome | 400-char fragment cap | Cap learned fragments at 80 chars | 338 long fragments -> 0 after refit |
| Chat polluted "right now" and screen time | Chat folds are app `Seen` and passed the screen filters | Exclude chat and CLI content from working memory, time ledger, recent activity, timeline and capture counters | Today now shows the real foreground window |
| Old profiles already overfit | Learned state persisted | Added `seen refit` and rebuilt the live profiles from `body` | Long fragments 0, Seen surface profile removed |
| URL token stored in the URL column | URL redaction ran on body only | Redact the URL field too | Live frame showed `[REDACTED:url_token]` |

## What the data says

- **Dedupe is a product feature, not a database detail.** After the fix, 155
  sightings collapsed into 56 screen rows, and no new exact duplicate was
  created. The remaining 4 duplicates all predate the fix.
- **A static screen should collapse to one row and a long dwell.** One idle
  browser tab produced 8 sightings on a single row. A YouTube tab that stayed
  open for 5 frames produced one row with 5 sightings in the same test.
- **Boilerplate is learned behavior, not a regex list.** The same page type can
  teach the profile both correct chrome and a paragraph if the sample is wrong.
  Training on distinct frames and short fragments is the difference between a
  clean store and a memory that forgets the document.
- **Browsers are the hard surface.** The accessibility tree contains the tab
  strip, address bar, timers, counters and page body in one flat text stream.
  The window title repeats inside the content and changes on its own.
- **Self-capture is real.** If the product UI runs inside a browser, process-name
  blacklists miss it. URL, title and window markers must be part of exclusion.
- **Time accounting is visible to users.** A day that says "1m" when they worked
  for an hour destroys trust faster than a retrieval miss.

## Founder-level lessons

1. **Capture is the commodity. Identity is the product.** UIA text is available
   to anyone. Deciding what counts as one moment, what counts as chrome, and
   what counts as a re-sighting is the defensible engineering.
2. **Evaluate memory quality, not frame count.** A scorecard should report
   distinct rows, sightings per row, duplicate rate, long-fragment rate,
   boilerplate strip ratio, and self-capture rate. Without that, every demo looks
   good and every real install drifts.
3. **Your own UI must be invisible to the capture layer.** Self-exclusion by app
   name is not enough. Use URL, window title and window handle markers, and
   exclude the product's own windows at ingest as a second line of defence.
4. **Boilerplate learning needs a poison guard.** Learn from distinct frames,
   cap fragment length, and never let one long-lived window teach its body as
   chrome. The cost of a false strip is a lost memory, not a noisy prompt.
5. **Dynamic chrome is the long tail.** Window titles, memory usage, timers,
   unread counts, and cursor coordinates all change. Exact hashes fail. The
   product needs either volatile-token normalization or a near-duplicate merge
   with a short recent window.
6. **Time is content.** The same model that powers search powers "what did I do
   today". First-sighting and re-sighting must agree across frames, the ledger,
   the timeline and the UI.
7. **A local-first agent is a stateful long-running process.** One instance,
   restart resilience, a visible heartbeat, and an install path normal users can
   survive. This is product work, not an afterthought.
8. **Trust and provenance should be in the first schema.** Making captured text
   untrusted, and every derived row cite frame ids, is much cheaper before
   the first migration than after.
9. **Model integration has sharp edges.** A reasoning model spent a 1,400-token
   output budget on reasoning and returned empty JSON. Setting reasoning effort
   to `none` and allowing enough output headroom fixed wiki extraction. Prompt
   caching later showed 4,352 cached tokens on a real follow-up turn, so stable
   prompt prefixes do pay off.
10. **The empty first run is the real onboarding.** A fresh install has no
    memory, no pages, no summaries and no proof. The agent install and the first
    ten minutes are the product's hardest UX problem.

## What the founders should hear

- The three-layer split (capture agent, local daemon, read-only MCP surface)
  holds up under real use. The daemon restarting did not break capture, and the
  MCP server reads the same DB while the daemon writes.
- The risky part is not the LLM. It is data hygiene: dedupe, chrome learning,
  self-capture, and time accounting. Those bugs are invisible in a staged demo.
- A local store with no pixels, redaction before write, loopback auth and a
  read-only MCP surface is a credible privacy story. Plaintext SQLite is still
  the honest caveat.
- A scorecard and a one-click capture install are worth more than another model
  integration. They turn "it worked on my machine" into "it works after a day".

## Fixed after the first audit

The first live run exposed these issues. They are now implemented, tested and
applied to the live store.

- **Volatile near-duplicates.** A frame that differs only by a short volatile
  line (a timer, memory usage, a view counter) now merges into the recent
  frame on the same surface. Long or substantive changed lines always create
  a new row.
- **Timeline recurrence.** `activity_events` stores one hourly row per frame
  sighting. The timeline now shows a long-lived screen in every hour it was
  seen, and `seen scorecard` reads the same ledger.
- **Old duplicates.** `seen dedupe` merges exact duplicate rows, sums their dwell
  time and sightings, and rewrites frame citations in wiki pages, facts,
  chronicles, loops, todos, nudges, working memory and activity events. It is
  dry-run first.
- **Self-capture.** Ingest rejects Seen's own UI by loopback port and by the exact
  browser tab title, including the case where the captured URL points somewhere
  else. `seen prune-self` removes rows written before the guard existed.
- **Loopback surface split.** `brave|localhost` and `brave|127.0.0.1` now share
  one surface key, so they share one boilerplate profile.
- **Password field defence.** A frame whose focused control is a password field
  is ignored at ingest, in addition to the agent's own skip.
- **Scorecard.** `seen scorecard` reports distinct frames, sightings per
  frame, duplicate groups, self-capture rows, long chrome fragments, strip
  ratio, derived memory and span.
- **Background model accounting.** Wiki, chronicle and open-loop calls now write
  to `llm_calls` with their kind, model, token usage and latency, so the usage
  stats cover derivation and not only chat.

Latest live audit after these fixes:

```
screen frames           168
screen sightings           381
sightings per frame     2.3
chat folds excluded        5
exact duplicate groups     0
self-captured rows         0
fragments over 80 chars    0
span                       79 min
```

The live repair also merged 4 old duplicate groups, pruned 27 self-captured
rows across two passes, and rebuilt the boilerplate profiles.

## Still open

- **Password-field skip end to end.** It is guarded at ingest and the agent
  skips password subtrees, but it was not exercised on a shared password field.
- **Fleet data.** This is one machine, one user, about 80 minutes. Treat the
  numbers as directional, not a benchmark.
- **Proactive memory.** Nudges, calendar attention and meeting briefs are in the
  schema but not generated yet.

## Phase 3: what the independent labels proved (2026-11-27)

Phase 1's pair packet was labeled by an independent labeler without seeing the
policy, thresholds or strata: 450 pairs, 382 SAME / 68 DIFFERENT / 0 UNCERTAIN.
Phase 3 scored the frozen 70/30 stratified holdout against the pre-registered
thresholds and then fixed only what the evidence required.

**Baseline before the fix.** Precision 1.000, recall 0.882, F1 0.938,
false-merge 0.000. Fifteen of sixteen pre-registered gates passed. The single
failure was title-chrome-only recall 0.000 (gate 0.80): 45 SAME pairs split
into 45 frames. On the 77 non-trivial holdout pairs (changed content only),
recall was 0.750. The 202 byte-identical pairs were perfect and prove nothing
about volatile changes, so they are reported separately and not used as the
claim.

**The root cause was a capture-time title race.** The test page rewrites
`document.title` every 2 seconds. The agent reads the window title and walks the
UIA tree a moment apart, so a frame can carry window-title stamp N while
Chromium's Document accessible name says `"<title N+1>: <url>"`. The old strip
matched the exact title only, and the URL suffix is longer than the 40-character
title allowance, so the line stayed in the identity text. It is not a volatile
token by the near-duplicate heuristic, so the frame became a new row.

**The fix is a normalization rule, not a merge relaxation.** Generic browser
chrome lines are now removed from identity content: the title-bar line (any
text plus a browser suffix), the tab-memory suffix, and the
`"<document title>: <url>"` Document accessible name. `body` still keeps the
full redacted text, so nothing is lost from the evidence row. Header-exact and
40-character title rules are unchanged.

| Holdout (frozen labels) | Before | After |
|---|---|---|
| Precision | 1.000 | 1.000 |
| Recall | 0.882 | 1.000 |
| F1 | 0.938 | 1.000 |
| False-merge rate | 0.000 | 0.000 |
| Non-trivial recall (77 pairs) | 0.750 | 1.000 |
| Title-chrome-only recall | 0.000 | 1.000 |
| Stored frames from 110 captures | 28 | 19 |

Every pre-registered gate now passes, including content retention 1.000,
duplicate-row rate 0, self-capture rate 0, timeline hour accuracy 1.000, ingest
p95 3.1 ms and UIA walk p95 624 ms. The bootstrap interval on a perfect score is
the degenerate `[1, 1]`, which means "no errors observed in this corpus", not
"error-free in the wild".

**Ablation rejected the tempting variants.** Exact hash (recall 0.529), stripped
hash (0.546) and focus-in-hash (0.403) are significantly worse than production.
Global volatile-token normalization scored well here (0.908) but was rejected
because no labeled pair differs only by a number, so its false-merge risk is
unmeasured. Recent-similarity 0.80 reached recall 1.000 with a false-merge rate
of 0.524: automatic near-identical merging is exactly the failure mode the
acceptance doc forbids. Details and paired McNemar tests are in
[eval/RESULTS.md](../eval/RESULTS.md).

**Lessons.**

- Title chrome is not only the title bar. Chromium's Document accessible name
  embeds the title and the URL, and a capture race can stamp it differently from
  the window title. Match the shape, not the exact string.
- The near-duplicate merge is what absorbs changing values; stripping titles
  without it is not enough. Every hash-only variant lost recall.
- Evaluate on changed-content pairs. Eight of ten synthetic surfaces are static;
  identical pairs will make any identity policy look perfect.
- Prefer a false split over a false merge. The variant with the best F1 on this
  corpus doubled as the worst false-merger and was rejected.
- Labels that are cheap to collect can still falsify a confident claim. The
  single failing gate was invisible in aggregate precision.

## Evidence in the repo

- [Capture write path](../src/memory/ingest.ts)
- [Boilerplate learning](../src/memory/boilerplate.ts)
- [Refit command](../src/cli.ts)
- [Dedupe tests](../tests/memory-ingest.test.ts)
- [Phase 3 results](../eval/RESULTS.md), [decision log](../eval/DECISION-LOG.md)
- [Conformance fixture](../eval/conformance/), [replay harness](../src/eval/replay.ts)
- [README](../README.md)

Commits: `9194742` (dedupe and boilerplate fixes), `9545928` (flash-only model).
The live DB backup taken before the repair is at
`~/.seen/backups/seen-pre-dedupe-fix.db`.
