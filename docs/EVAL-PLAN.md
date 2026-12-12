# Seen capture-identity evaluation: Phase 1 plan and rerun guide

Phase 1 builds the raw evidence base and the measurement harness for Seen's
capture identity system. It does not tune the dedupe, boilerplate or timeline
policy. The independent labeler labels the pair packet after Phase 1 stops; an
overseer scores the labeled holdout against the pre-registered thresholds in
`eval/ACCEPTANCE.md` and `eval/thresholds.json`.

## Why this exists

The live product was previously judged by eyeballing the live database. That
cannot separate capture problems from identity problems, cannot be rerun, and
cannot be labeled independently. This phase replaces that with:

1. an opt-in **raw UIA journal** written by the real Windows capture agent,
   before the daemon normalizes anything;
2. a **deterministic replay** that feeds those raw frames through the real
   `ingestFrame` path into a throwaway database with a frozen clock;
3. a **raw corpus** captured only from local pages we generate, so no private
   screen content is involved;
4. an **unlabeled pair packet** of same-surface frame pairs stratified by
   volatility type, for independent labels;
5. **pre-registered thresholds** and a scorer that reports pairwise merge
   precision/recall/F1, false-merge rate, content retention, duplicate rows,
   self-capture, timeline hour accuracy, ingest latency and agent UIA walk
   latency, with bootstrap confidence intervals and a train/holdout split.

## Pipeline

```
Windows capture agent (UIA, text only)
  capture.ps1 -JournalOnly -RawJournalPath <temp> -RawJournalWindowTitle <marker>
        |  one JSONL row per capture:
        |  redacted raw node list + the CaptureFrame the agent would post
        v
/tmp/seen-eval-raw/corpus.frames.jsonl        (local, never committed)
        |
        |  src/eval/replay.ts
        |  rebuild CaptureFrame from nodes -> frozen clock -> temp SEEN_HOME/DB
        |  -> real ingestFrame -> partition.jsonl + snapshots.jsonl + activity.jsonl
        v
/tmp/seen-eval-raw/replay/partition.jsonl      (frame -> stored frame, deterministic)
        |
        |  src/eval/build-pairs.ts
        v
eval/pairs/pairs.jsonl + LABEL-TEMPLATE.csv   (committed, redacted, unlabeled)
        |
        |  independent labeler
        v
labels.csv
        |
        |  src/eval/score.ts (overseer only)
        v
holdout metrics + bootstrap CIs + gate verdict against eval/thresholds.json
```

## Raw material

### Raw UIA journal

`agent/windows/capture.ps1` gained an opt-in journal mode. It writes one JSONL
row per capture to a caller-provided temp directory before the daemon sees the
frame. A row carries:

- capture time and capture/walk durations;
- process name/PID, window title, URL, domain, window handle, foreground
  breadcrumb and whether the window was actually the foreground window;
- the pre-normalization UIA node list: control type, name, value, focus flag,
  offscreen flag, bounding rectangle, depth, class name and automation id;
- the normalized `CaptureFrame` the agent would have posted, for replay
  fidelity checks;
- `limits` and `walk` metadata (node cap, char cap, depth cap, redaction count).

Privacy properties:

- journal mode is off unless `-RawJournalPath` is passed;
- it refuses to start without a target window title or an app/title allowlist,
  so it cannot record whichever window happens to be in front;
- the journal only goes to a caller-provided temp directory, with a
  current-user-only ACL where Windows supports it;
- password/secure controls and their subtrees are never collected;
- a conservative subset of the daemon redaction rule bank runs on every node
  name/value, focused-element name/path and the clipboard line;
- `-JournalOnly` mode posts nothing, so the live `~/.seen` database is never
  touched;
- the repo contains no raw captured content, only the harness, synthetic
  fixtures and a redacted manifest.

### Why the corpus capture runs off-screen, not "headless"

A truly headless Chromium has no OS window and therefore no Windows UI
Automation tree; the real capture agent would see nothing. Headless would mean
synthesizing frames, which defeats the point of measuring the capture path.

Instead `eval/capture/surface-session.ps1` launches the browser **without
activation** (`CreateProcess` with `SW_SHOWMINNOACTIVE`), restores it without
activation, moves it off the visible desktop, and captures it by handle. The
desktop user's foreground window is never read and never changed. With
`--force-renderer-accessibility` and the backgrounding flags off, the page
content and local keyboard focus are still fully visible to UIA. This is the
headless-equivalent that keeps the real UIA path intact.

Safety filters on the capture path: process-name allowlist, window-title
allowlist and URL-host allowlist must all match before a window is walked; an
unmatched window is never read and never journaled.

### Corpus

- `src/eval/local-pages-server.ts` serves the ten surfaces from local pages:
  timer, counter, changing title, moving focus, substantive paragraph swap,
  appended chat messages, long page, short page, nested controls, and a repeat
  visit of the timer page.
- `src/eval/corpus-capture.ts` opens Chrome (7 surfaces), Edge (1) and Brave (1)
  in isolated profiles, one surface at a time, and drives the agent into
  `/tmp/seen-eval-raw`.
- The corpus is 110 frames over ten surfaces and three browser processes.
  Raw frames, replay output and pair candidates live only in the temp directory.
  The committed `eval/manifest.json` carries counts, surface keys, capture
  statistics and replay hashes, never page text or raw trees.

## Harness

### `src/eval/rawframe.ts`

Parses raw journal JSONL, validates it, and rebuilds the `CaptureFrame` from the
raw node list. The rebuild mirrors `Get-SeenUiaRawFrame` / `Get-SeenUiaRawTree` in
`agent/windows/lib.ps1` (line assembly, dedupe, tree char cap, configured char
cap, URL candidates, clipboard prefix). It reports whether the rebuild matches
the frame the agent recorded at capture time; the replay CLI fails if any row
mismatches.

### `src/eval/replay.ts`

`runReplay` freezes each frame's clock at its capture timestamp, creates a
throwaway `SEEN_HOME` and SQLite database, calls the real `ingestFrame`, and
emits a partition report:

| Field | Meaning |
| --- | --- |
| `replayIndex` | Position in the replay order |
| `sourceIndex` | Position in the input journal |
| `frameId` | Journal row id |
| `surface`, `app`, `capturedAt` | Normalized identity inputs |
| `status` | `inserted`, `updated` or `ignored` |
| `ignoredReason` | `paused`, `blacklisted`, `secure_input`, `empty` |
| `snapshotId` | Replay-canonical stored frame id (`snap-0001`, ...; the output field is still named `snapshotId`), assigned in insertion order so the file is byte-identical across runs |
| `sightingCount`, `durationS`, `redactions` | Ingest result fields |

Options: `--order file|shuffle`, `--seed N`, `--duplicates none|each`,
`--frames raw|recorded`. The CLI writes `partition.jsonl`, `summary.json`,
`snapshots.jsonl`, `activity.jsonl`, `frames-resolved.jsonl`, `latency.json`
and `frame-fidelity.json`, and prints the partition SHA-256.

### `src/eval/build-pairs.ts`

Builds the unlabeled packet: all within-surface combinations for ten-frame
surfaces, a deterministic visit-aware sample for the twenty-frame repeat-visit
surface, then a fixed-seed shuffle and ids `p0001`.. Redacted excerpt, line diff,
timestamps, visit flag and focus metadata are included; no label or policy
decision is.

### `src/eval/score.ts`

Joins labels, partition and stored frame exports. Computes the pairwise confusion
matrix, precision/recall/F1/false-merge rate with percentile bootstrap intervals,
per-stratum metrics, content retention, system metrics (duplicates, self-capture,
timeline hour accuracy, latency, walk time), applies the pre-registered gates,
and returns `PASS`, `FAIL` or `INCOMPLETE`. It is shipped tested but never run
on real labels in Phase 1.

### Policy-change boundary

Phase 1 does not change capture identity policy. The only product-code change is
the opt-in journal mode in `agent/windows/` plus the eval-only target-window
switch it uses to capture without stealing focus. `src/memory/ingest.ts`,
`boilerplate.ts`, `repair.ts` and `api/today.ts` are untouched.

## Exact rerun commands

From the repository root:

```sh
# 0. baseline checks
bun run typecheck
bun test

# 1. capture the corpus (Windows interop, off-screen, no daemon, no live DB)
bun src/eval/corpus-capture.ts --out /tmp/seen-eval-raw --frames 10 --interval 2

# 2. deterministic replay, twice, and compare
bun src/eval/replay.ts --journal /tmp/seen-eval-raw/corpus.frames.jsonl --out /tmp/seen-eval-raw/replay
bun src/eval/replay.ts --journal /tmp/seen-eval-raw/corpus.frames.jsonl --out /tmp/seen-eval-raw/replay2
cmp /tmp/seen-eval-raw/replay/partition.jsonl /tmp/seen-eval-raw/replay2/partition.jsonl

# 3. order/duplicate probes (no labels needed)
bun src/eval/replay.ts --journal /tmp/seen-eval-raw/corpus.frames.jsonl --out /tmp/seen-eval-raw/replay-shuffled --order shuffle --seed 1234
bun src/eval/replay.ts --journal /tmp/seen-eval-raw/corpus.frames.jsonl --out /tmp/seen-eval-raw/replay-dups --duplicates each

# 4. rebuild the committed synthetic fixture and the redacted packet/manifest
bun src/eval/build-fixtures.ts
bun src/eval/build-pairs.ts --corpus /tmp/seen-eval-raw/corpus.frames.jsonl --out eval/pairs

# 5. after independent labeling (overseer only; not run in Phase 1)
bun src/eval/score.ts \
  --pairs eval/pairs/pairs.jsonl \
  --labels /path/to/labeled.csv \
  --partition /tmp/seen-eval-raw/replay/partition.jsonl \
  --snapshots /tmp/seen-eval-raw/replay/snapshots.jsonl \
  --thresholds eval/thresholds.json \
  --replay-summary /tmp/seen-eval-raw/replay/summary.json \
  --latency /tmp/seen-eval-raw/replay/latency.json \
  --manifest eval/manifest.json \
  --split holdout \
  --out /tmp/seen-eval-raw/score.json
```

A single-surface retry for debugging:

```sh
bun src/eval/corpus-capture.ts --out /tmp/seen-eval-probe --frames 3 --surface edge-short
```

## Metrics

Definitions, point thresholds, confidence-bound rules, the holdout split and the
falsification criteria are pre-registered in `eval/ACCEPTANCE.md` and
`eval/thresholds.json`. The short version:

- pairwise merge precision, recall, F1 and false-merge rate over the 450 labeled
  pairs, 95% percentile bootstrap intervals (10,000 resamples, fixed seed);
- content retention: substantive changed lines from distinct-moment pairs still
  present in the stored body of their own stored frame;
- duplicate-row rate and exact duplicate groups from the replay database;
- self-capture rate from replay stored frames;
- timeline hour accuracy: each accepted frame credited to the activity hour of
  its frozen capture clock;
- ingest latency p95 from replay wall time;
- agent UIA walk p95 from the capture agent's own `walkDurationMs`;
- 70/30 stratified train/holdout split; gates apply to holdout;
- independent labels are authoritative.

## Privacy handling

- No screenshots and no OCR: UIA text only.
- No daemon and no live database are used: replay uses a temp `SEEN_HOME`; the
  capture agent runs journal-only, so nothing is posted.
- Corpus pages are generated locally and contain no private text.
- Capture is off-screen and non-activating; the desktop foreground window is
  never read. Process/title/URL allowlists are checked before any window walk.
- Raw journals contain redacted node text and stay in `/tmp/seen-eval-raw`
  (mode 0700) with the Windows temp copies deleted after the run.
- Everything committed under `eval/` is redacted and truncated: no raw UIA
  trees, no full frame bodies, no process ids, window handles, thread ids or
  absolute paths.

## What the independent labeler receives

Read:

- `eval/pairs/pairs.jsonl` (the 450 candidate pairs);
- `eval/pairs/SCHEMA.md` (fields);
- `eval/pairs/LABEL-INSTRUCTIONS.md` (definitions and process);
- `eval/pairs/LABEL-TEMPLATE.csv` (to fill in labels).

Do not read before labels are frozen:

- `eval/pairs/STRATA.md` (opaque stratum mapping);
- `eval/ACCEPTANCE.md` and `eval/thresholds.json` (thresholds);
- `docs/EVAL-PLAN.md` (this file);
- replay output, the raw corpus, or Seen's identity source code.

The labeler labels each pair `SAME_MOMENT`, `DIFFERENT_MOMENT` or `UNCERTAIN`.
The packet is not labeled by the Phase 1 owner.

## What Phase 1 cannot prove

- One machine, one user, one capture round, ten synthetic surfaces. This is not
  fleet data and not a benchmark of real browsing.
- No independent labels exist yet, so no pairwise score is reported here.
- Off-screen capture is faithful to the foreground path for text, URL, title
  and local focus, but foreground vs background rendering can differ on
  animation-heavy or occluded pages.
- The agent infers `https` when a browser hides the scheme in the address bar;
  those URLs are consistent across a surface but not canonical.
- The corpus is deliberately small (110 frames) so a 300-500 pair packet stays
  labelable; confidence intervals on the holdout will be wide, which is why the
  gates use both point and CI-bound requirements.
- Policy behavior is measured only through the real ingest path; the harness
  does not prove that an alternative policy would be better. That is Phase 2's
  ablation.
