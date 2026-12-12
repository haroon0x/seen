# Live canary: accepted capture-identity policy

Status: **OPERATIONAL CANARY. NOT VALIDATION.**
This document records an operational deployment check of the accepted policy on
the live store. It is not blind validation, not a generalization claim, and not
the 7-day verdict. The Phase 3b blind result remains CONDITIONAL/INCOMPLETE (see
`eval/blind/BLIND-RESULTS.md` and `eval/blind/DEVIATIONS.md`); a clean canary
here does not upgrade that status.

## Deploy

| Item | Value |
| --- | --- |
| Deploy commit | `97cd439` (HEAD at deploy) |
| Accepted policy commit | `bb42352` |
| Policy source diff vs accepted | empty (`src/memory`, `src/api`, `agent/windows`) |
| Worktree at deploy | clean for the repo; no policy files modified |
| Deployed at | 2026-11-27T12:16:28Z |
| Daemon | `bun src/cli.ts serve --port 7333`, pid 120704, log `/tmp/koi-canary/daemon.log` |
| Capture agent | installed from deploy commit to `%LOCALAPPDATA%\Koi\agent`, endpoint `http://127.0.0.1:7333`, interval 8 s, clipboard off, run entry `Koi Capture` |
| Live DB backup | `~/.koi/backups/koi-pre-phase4-20261127T121519Z/koi.db` |
| Backup SHA-256 | `2db9ce63bed5327d9c052c0428ce1876cc91898990a9901a45babe36529d6cfb` |
| Backup integrity | `PRAGMA integrity_check` = ok, 220 snapshots (6 chat folds) |

The old daemon on 7333 was stopped before the backup was taken, so the backup is
a quiescent copy. No live rows were deleted, merged or repaired.

## Canary window

| Item | Value |
| --- | --- |
| Deploy / intended window start | 2026-11-27T12:16:28Z / 2026-11-27T12:16:41Z |
| Planned end | 2026-11-27T13:16:41Z |
| Effective capture segments | frames at 12:16:41; 13:38:34–13:41:00; 14:11:11; 14:25:28–14:26:18 (then continued while unlocked) |
| Measurement end | 2026-11-27T14:27:50Z |
| Capture-active time | **≈ 3–5 min of distinct-frame bursts across a 2 h 11 m deployment window**; never one continuous hour |
| Capture loop | running the whole time; skipped captures have no foreground window while the Windows session is locked |
| Commands run at deploy (before capture) | `koi scorecard`, `koi dedupe --dry-run`, `koi prune-self --dry-run`, `GET /api/today` |
| Acceptance | zero new self-captured rows, zero new exact duplicate groups, zero long boilerplate fragments, no content loss **plus** the planned one-hour observation |

**Status: PARTIAL / INCONCLUSIVE as a one-hour canary.** The Windows
workstation session locked and unlocked repeatedly during the deployment window
(locks from ≈12:16:44Z to 13:38:34Z and from ≈13:46:05Z onward, with short active
bursts at 13:38–13:41, 14:11 and 14:25). While locked, `GetForegroundWindow`
returns no window, so the live agent correctly skips and no frames are ingested;
unlocking automatically resumes capture. A one-hour continuous observation could
not be completed in this session. The safety metrics below cover the captured
portions only. The daemon and capture loop are left running for a follow-up
window.

## Baseline (old daemon, capture stopped, 2026-11-27T12:14:50Z)

```
CAPTURE
  screen snapshots           214
  screen sightings           458
  sightings per snapshot     2.1
  chat folds excluded        6
  exact duplicate groups     0 (0 extra rows)
  self-captured rows         0
  span                       92 min

BOILERPLATE
  fragments                  3192
  fragments over 80 chars    0
  learned surfaces           15
  content/body ratio         0.842

DERIVED
  wiki pages                 0
  current facts              0
  chronicles                 3
  open loops                 0
```

`koi dedupe --dry-run`: 0 groups / 0 rows. `koi prune-self --dry-run`: 0 rows.
Timeline before canary: hours `2026-11-27T13` and `T14` (local Asia/Calcutta),
62 and 152 snapshots, after the capture loop had already stopped at
2026-11-27T09:47:44Z.

## Deploy-time snapshot (2026-11-27T12:16:28Z, first post-deploy frame seen)

```
screen snapshots           215
screen sightings           463
sightings per snapshot     2.2
chat folds excluded        6
exact duplicate groups     0 (0 extra rows)
self-captured rows         0
fragments over 80 chars    0
content/body ratio         0.843
DB size                    6,148,096 B (+ WAL)
```

## Live-window measurements (captured portion only)

Read-only queries against the live DB; no content was copied or inspected.

### Captured portions (cumulative, 12:16:41Z → 14:27:50Z)

| Metric | At resume baseline (13:39:30Z) | End (14:27:50Z) | Delta |
| --- | --- | --- | --- |
| Screen snapshots | 221 | 239 | **+18** (24 rows first captured at/after the first post-deploy frame) |
| Screen sightings | 470 | 531 | +61 |
| Chat folds | 6 | 6 | 0 |
| Exact duplicate groups / rows | 0 / 0 | 0 / 0 | **0 / 0** |
| Self-captured rows | 0 | 0 | **0** |
| Boilerplate fragments over 80 chars | 0 | 0 | **0** |
| Content/body ratio | 0.846 | 0.843 | -0.003 |
| DB file size | 6,148,096 B | 6,799,360 B | +651,264 B (+10.6%) |
| WAL size | 2,797,512 B | 4,177,712 B | +1,380,200 B |

Rows first captured in the deployment window: 24 screen rows; 67 sightings; apps
`chrome` 15 rows, `brave` 7 rows, `LockApp` 2 rows (lock-screen transition, see
anomalies); `Goldfish` 0 rows (blacklist works). Chat folds 0.

### Whole deploy-to-end window (12:16:28Z → 14:10:17Z, 1 h 53 m 49 s elapsed)

| Metric | Deploy baseline | End | Delta |
| --- | --- | --- | --- |
| Screen snapshots | 215 | 239 | +24 |
| Screen sightings | 463 | 531 | +68 |
| Chat folds | 6 | 6 | 0 |
| Exact duplicate groups / rows | 0 / 0 | 0 / 0 | 0 / 0 |
| Self-captured rows | 0 | 0 | 0 |
| Long boilerplate fragments | 0 | 0 | 0 |
| Boilerplate fragments (all) | 3,303 | 3,609 | +306 (normal short-chrome learning during 67 sightings) |
| Content/body ratio | 0.843 | 0.843 | 0.000 |
| Discovered surfaces | 15 | 16 | +1 |

`koi dedupe --dry-run`: 0 groups / 0 rows (unchanged).
`koi prune-self --dry-run`: 0 rows (unchanged).

### Timeline hours after

- `2026-11-27T13` (local): 62 snapshots, 1,758 s (pre-canary history)
- `2026-11-27T14` (local): 152 snapshots, 2,202 s (pre-canary history)
- `2026-11-27T17` (local): 2 snapshots, 61 s (first post-deploy frame)
- `2026-11-27T18` (local): 15 snapshots, 441 s (first unlock burst; apps include
  chrome, brave and LockApp)
- `2026-11-27T19` (local): 8 snapshots, 121 s (second unlock burst)
- `trackedSecondsToday` 4,718 s -> 4,823 s; `lastFrameAt` 2026-11-27T14:27:48Z at
  measurement end (live at end of window; capture continued after the
  calculation)

### Capture/ingest health

- Daemon: healthy, uptime 7,942 s at end, `paused: false`, 0 ERROR lines.
- Capture agent: process alive, single instance (mutex), interval 8 s, no
  ERROR lines caused by capture itself. Agent log has 3 ERROR lines total: two
  historical from earlier manual journal probes, one benign
  "another capture instance is running; exiting" at 12:34:08Z from the
  single-instance guard. Remaining agent activity logs are DEBUG-level and
  suppressed by default, so skipped captures during a lock leave no log noise.
- Scheduler: chronicles 3 -> 4 during the window, no daemon errors; wiki still 0.
- Ingest path: 67 sightings across four short unlock bursts while unlocked, at
  the configured 8 s cadence; no failed posts to the daemon in the daemon log.

## Anomalies

1. **Windows session lock stops live capture (primary).** The workstation
   locked and unlocked repeatedly during the window: ~12:16:44Z–13:38:34Z
   (81 min 50 s), then ~13:46:05Z onward with short active bursts at 13:38–13:41,
   14:11 and 14:25. During lock, `GetForegroundWindow` returns no window and the
   agent skips; this is correct behavior for a foreground capture agent, not a
   Koi bug. Capture resumes automatically on unlock. This is why a one-hour
   continuous window was not completed; the deployment window spanned 2 h 11 m.
2. **Lock screen captured twice.** Two `LockApp` rows (2 sightings, 16 s total,
   ~550 content chars) were captured during lock transitions, and `LockApp`
   appears in the timeline apps list for `2026-11-27T18`. They are not Koi
   self-captures and not private page content, but they are unwanted surfaces.
   No live tuning was done. Follow-up: after review, add `LockApp`/`LogonUI` to
   the capture `blacklistApps` through the normal settings path and re-measure
   in the next window; do not repair the live rows during the canary.
3. **Benign single-instance event.** The agent log has one
   "another capture instance is running; exiting" line at 12:34:08Z. The
   Windows mutex did its job and the first loop kept running; no frames were
   lost because of it (the session was locked at the time).
4. **WAL growth.** WAL grew to 4.15 MB over the window (normal for an active
   writer with no checkpoint/restart); the DB file itself grew 10.6%. Leave to
   normal checkpointing; not an integrity issue (`integrity_check` ok on the
   pre-deploy backup, daemon healthy).

## Acceptance check (observed portion only)

| Criterion | Result on captured portion |
| --- | --- |
| Zero new self-captured rows | PASS (0; self-capture candidates 0) |
| Zero new exact duplicate groups | PASS (0 groups / 0 rows; dedupe dry-run 0) |
| Zero long boilerplate fragments | PASS (0 fragments over 80 chars) |
| No content loss | PASS on observed rows (content/body per new row 0.96; overall ratio stable 0.843 -> 0.843; prune-self 0) |
| One-hour live observation | **NOT MET** (≈3–5 min of distinct-frame bursts across a 2 h 11 m window due to repeated Windows session locks) |

Per the task rule, a failed window stops the canary for reporting: no tuning,
repair or merge was performed on live data. The daemon and capture loop remain
running; the next one-hour window must be re-run while the operator's session is
unlocked before any canary acceptance is claimed.

## 7-day follow-up plan

1. Keep the daemon and capture loop running. Do not repair, merge or prune live
   rows during the follow-up unless a safety failure is observed.
2. At +24 h and +7 d, run `koi scorecard`, `koi dedupe --dry-run`,
   `koi prune-self --dry-run` and a `/api/today` timeline check; record counts
   against the window-start values in this file.
3. Acceptance for the 7-day follow-up remains: zero new self-captured rows,
   zero new exact duplicate groups, zero long boilerplate fragments, and no
   content loss (content/body ratio not collapsing; spot-check that search still
   returns full evidence via `get_snapshots`).
4. Capture one representative title-churn window and confirm one row per
   distinct state (no one-row-per-frame pattern); do not tune policy on live
   data.
5. If any safety failure appears, stop the capture loop, keep the daemon up for
   read access, back up the DB, and report before changing code.
6. Live data is never committed and its content is never copied into the repo.
   Only aggregate metrics and command evidence belong in this file.

## What this canary can and cannot show

- Can: the accepted code deploys, captures, ingests, redacts, dedupes, keeps
  time and timeline consistent, and did not self-capture during the captured
  portion. That is an operational check on four short unlock bursts (24 new
  screen rows), not a one-hour canary and not validation.
- Cannot: validate identity precision/recall (no labels on live data), prove
  generalization (one machine, one window, user-dependent content), or replace
  the blind validation and 7-day follow-up.

## Post-canary fix (wrap-up)

The canary found two `LockApp` rows during lock transitions. Fixed after the
canary was reported, not tuned on live data:

- Ingest now hard-rejects `LockApp`, `LogonUI`, `Windows Security`, `ConsentUI`
  and `UserAccountControl` as system UI. These are not configurable away by
  accident.
- The Windows agent hard-skip list now also includes `LockApp`, `LogonUI` and
  `Windows Security`.
- Added an ingest test proving a `LockApp` frame is ignored.

The two old `LockApp` rows remain in the live DB as historical evidence; no live
row was deleted during wrap-up. The next one-hour canary should run on the new
commit and confirm zero new lock-screen rows.

The one-hour observation criterion and the blind protocol's sample-size gap are
still open and are not upgraded by this fix.
