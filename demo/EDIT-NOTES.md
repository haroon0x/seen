# Seen demo tour: QA edit notes for raw take

Source inspected: `/tmp/opencode/seen-raw-tour2.mp4`
Date of inspection: 2026-12-13
Verdict: PROBLEMS FOUND (one content problem, see Canvas below). Everything else is ready to edit once the Canvas segment is cut or reframed and the white flash frames are removed.

## Source media (ffprobe)

| Item | Value |
|---|---|
| Duration | 42.900 s |
| File size | 2,474,631 bytes (2.4 MB) |
| Container | MP4 (QuickTime / MOV compatible) |
| Video codec | H.264 / AVC, High profile, level 3.2 |
| Resolution | 1510 x 730 |
| Frame rate | 30 fps constant |
| Frames | 1287 |
| Video bit rate | 459,038 bps (format bit rate 461,469 bps) |
| Pixel format | yuv420p, progressive |
| Audio | none (1 video stream only) |
| Encoder tag | Lavc61.3.100 libx264 / Lavf61.1.100 |

Method: 1 fps contact sheet at 480 px wide (`/tmp/opencode/qa-contact.png`), full size frames at key moments, 2 fps fine tiles for each transition (Ask, Search, Canvas, start, Settings), plus frame difference analysis at 10 fps and scene detection for blank frames. Full size frames checked singly for Today hero, Timeline, Search results, Canvas open, Ask answered, and Settings Capture.

## Segment table (raw timestamps)

| # | Segment | Raw start to end | Recommendation |
|---|---|---|---|
| 1 | Today hero, "Good afternoon." | 00:00.00 to 00:02.43 | Keep trimmed. Keep 00:00.00 to 00:01.40. Static frame, no motion. |
| 2 | White flash transition | 00:02.43 to 00:02.63 | Cut completely (0.20 s blank). |
| 3 | Timeline, "Today" time axis | 00:02.63 to 00:07.27 | Keep trimmed. Keep 00:02.90 to 00:04.90 (after fade in). Static after about 00:03.00, no scroll. Cut before 00:07.27. |
| 4 | White flash transition | 00:07.27 to 00:07.50 | Cut completely (0.23 s blank). |
| 5 | Search, empty state | 00:07.50 to 00:10.95 | Keep tail only. Keep 00:10.20 to 00:11.00. The word Harborlight fills instantly between 00:10.50 and 00:11.00, typing is not shown letter by letter. |
| 6 | Search results for Harborlight | 00:11.00 to 00:14.50 | Keep trimmed. Results render at about 00:11.20 to 00:11.30. Keep 00:11.30 to 00:13.10. |
| 7 | Captured moment drawer opens | 00:14.50 to 00:14.80 | Keep. Slide in transition, background blurs. Keep 00:14.50 to 00:15.10. |
| 8 | Captured moment, text tab | 00:14.80 to 00:17.70 | Keep trimmed. Keep 00:15.10 to 00:16.70. Verbatim text is readable and static. |
| 9 | Captured moment, canvas tab | 00:17.70 to 00:21.57 | PROBLEM, see below. Recommended: cut from final cut. Optional limitation beat only: 00:17.80 to 00:19.00 max, only if the script frames it as a limitation, never as a control map demo. |
| 10 | White flash transition | 00:21.57 to 00:21.70 | Cut completely (0.13 s blank). |
| 11 | Ask, empty new conversation | 00:21.70 to 00:25.60 | Keep trimmed. Keep 00:22.00 to 00:23.30. Fade in to about 00:22.20, then static. The typed question is not shown in the input, submission appears abruptly at 00:25.60. |
| 12 | Ask submit beat | 00:25.60 to 00:25.90 | Keep short. Keep 00:25.60 to 00:25.90. Dim user bubble plus typing dots only. |
| 13 | Ask answered (retrieval) | 00:25.90 to 00:31.70 | Keep trimmed, do not cut before the answer. Answer text becomes readable at 00:25.90. Keep 00:25.90 to 00:28.60. |
| 14 | Settings, Reasoning model tab | 00:31.70 to 00:36.20 | Keep trimmed. Transition 00:31.70 to 00:32.00, then static. Keep 00:32.00 to 00:33.70. |
| 15 | Settings, Capture tab | 00:36.20 to 00:38.60 | Keep trimmed. Transition 00:36.20 to 00:36.60, then static. Keep 00:36.40 to 00:38.10. Cut before the flash at 00:38.60. |
| 16 | White flash transition | 00:38.60 to 00:38.87 | Cut completely (0.27 s blank). |
| 17 | Return to Today hero (outro) | 00:38.87 to 00:42.90 | Keep trimmed. Fade in 00:38.90 to 00:39.40, then static. Keep 00:39.40 to 00:40.90, then fade out or end card. |

Raw keep ranges above sum to about 17.5 s before editor transitions.

## Key verification results

### (a) Branding

Pass for all visited segments. No "Koi" string was seen in the 1 fps contact sheet, the 2 fps fine tiles, or any full size frame checked.

- Sidebar logo (orange icon plus lowercase "seen") is visible top left on Today (00:00.00), Timeline (00:04.00), Search (00:12.00), Ask (00:26.10), Settings Model (00:33.00), Settings Capture (00:37.00), and the outro (00:39.40 plus). During the captured moment drawer (00:14.50 to 00:21.57) the background intentionally blurs, so the logo is blurred there, which is a modal effect, not wrong branding.
- Top bar titles match the page: Today, Timeline, Search, Ask Seen, Settings.
- In page brand lines: "EVERYTHING SEEN HAS SEEN" on Search, "YOUR SEEN" on Settings, "Ask Seen out loud" voice panel on Ask (00:21.70 to 00:25.60).
- Ask input placeholder, visible 00:21.70 to 00:31.70: "Ask what Seen remembers..."
- Today input placeholder is generic ("Ask about your day, a person, a project...") at 00:00.00 to 00:02.43 and 00:38.87 to 00:42.90. It carries no wrong brand name, so it is not a branding failure, but the Ask page placeholder is the one that says Seen.
- Pages never visited in this take (Wiki, Privacy, MCP, Data, About) could not be checked and do not appear on screen.

### (b) Data is fictional seeded Harborlight only

Pass, no blocking privacy issue found. No email address, no personal home path (no `/home/...` or `C:\Users\...`), and no real credential is visible in any inspected frame.

Visible content is consistently the seeded fiction: project Harborlight, app harborlight-app, channel #harborlight-standup, people Ruth Calder, Felix Rowe, June Park, and Mina Okafor, org North Pier Studio, apps Slack, VS Code, Brave, and Terminal.

Segment notes:

- Today hero, Right Now card (00:00.00): terminal text explicitly says the fixture is "fabricated for this demo" and uses the AWS documentation example value, with the key shown only as `[REDACTED:aws_key]`. Paths shown are generic repo relative (`docs/examples/redaction-fixture.txt`, `src/chart`). A truncated domain at the very bottom edge reads `example.com`. Benign.
- Timeline (00:04.00): moments are Harborlight only (beta freeze Thursday, pull request 284, palette approval). Names are the seeded people above.
- Search results (00:12.00): "14 moments, 0 pages, 3 summaries", Harborlight highlights. The Brave result header shows "From: Mina Okafor, North Pier Studio" with no email address string.
- Captured moment text tab (00:15.00): verbatim lines by Ruth Calder, Felix Rowe, and June Park about the Harborlight beta freeze, tile cache fix, legend spacing, QA pass, offline tide table, and store screenshots. Fictional.
- Ask answered (00:26.10): retrieval bullet cites "Stack, Dec 12, 03:35 PM" plus Ruth Calder and June Park lines about the chart fix. Fictional. A short thread label "thread · 7cc487" is visible. That is a 6 character local thread identifier, not a credential, but the editor may note it is on screen from 00:25.90 to 00:31.70.
- Settings Reasoning model (00:33.00): provider is "off · local recall only" and status is "not connected". The base URL shown is the public string `https://api.openai.com/v1`. The api key field shows only a masked `sk-...`, no key material is visible. Model names shown: gpt-4.1, gpt-4.1-mini, text-embedding-3-small. Config hint shown is the generic `~/.seen/config.json (0600)`, with no username.
- Settings Capture (00:37.00): command shown is `seen capture --interval 8`. Agent line shows the generic repo relative path `agent/windows/install.ps1` plus "loopback only". Times shown (Dec 13, 02:19 PM, 9 moments) match the fictional demo day used across the tour.

### (c) Ask answer is visible before the cut to Settings

Pass. The answer is on screen well before Settings starts at 00:31.70.

- At 00:25.70 the user bubble "What was the Slack chart bug?" is still dim and only typing dots show. No answer text yet.
- At 00:25.90 the answer text is fully readable. This is the first readable answer frame.
- First line of the answer, quoted exactly as rendered: "no model is configured, so this is retrieval, not an answer. here is what your memory has for \"What was the Slack chart bug?\"."
- The same answer block also shows the follow up pill "set a provider in settings and i can read this properly." Editor note: the visible answer is a local retrieval result, not a model generated answer. If narration calls it an answer, the script should match what is on screen, or the editor should keep the first line in frame so the retrieval framing is honest.

### (d) Canvas shows the control map

FAIL. This is the one content problem in the take.

- The canvas tab is selected at about 00:17.70 and is readable from 00:17.80 to 00:21.57.
- What is actually shown in the drawer at 00:18.00 (checked full size) and through 00:21.00: tab label "canvas" selected, right aligned label "no geometry", line "Reconstructed from UI Automation geometry. Nothing here touches the desktop.", and the empty state box "This frame was captured before geometry was enabled." plus "Newer captures include a control map you can read and annotate."
- No control map, diagram, or annotated geometry is drawn anywhere in 00:17.70 to 00:21.57. The drawer is an explanation of absence, not the feature working.
- Editor instruction: cut 00:17.70 to 00:21.57 from the final tour, or keep at most 00:17.80 to 00:19.00 explicitly framed as a known limitation. Do not caption, narrate, or thumbnail this segment as a control map demo. To claim the Canvas control map in the tour, reshoot with a capture that has geometry enabled so the map actually renders.

### (e) Spinners, blank pages, frozen frames over 2 seconds

- No spinner was seen in the contact sheet or in any fine tile. The only loading indicator is the Ask typing dots at 00:25.70 to 00:25.90 (about 0.2 s).
- Blank full white frames exist but each lasts under 0.3 s (scene detection, near white full frame): 00:02.43 to 00:02.63, 00:07.27 to 00:07.50, 00:21.57 to 00:21.70, and 00:38.60 to 00:38.87. None exceeds 2 seconds, but every one must be cut out. Leaving even a few frames will read as a white flash glitch.
- Static holds over 2 seconds are listed under Dead air below. They are intentional UI holds (the screencast UI does not move, and the mouse cursor is effectively invisible throughout), not codec freezes. Frame difference analysis confirms near zero change during those holds.
- Other editor hazards: Search typing is an instant fill between 00:10.50 and 00:11.00 (results then render at about 00:11.20), and the Ask question appears as a bubble at 00:25.60 without the typed input being shown first. Narration should not promise letter by letter typing for either beat.

## Dead air list (static holds over 2 seconds, no visible change)

Trim each hold to the keep range in the segment table.

| Raw range | Hold | Length |
|---|---|---|
| 00:00.00 to 00:02.43 | Today hero static | 2.43 s |
| 00:03.00 to 00:07.27 | Timeline static after fade in | about 4.3 s |
| 00:07.80 to 00:10.95 | Search empty state static | about 3.1 s |
| 00:11.30 to 00:14.50 | Search results static | about 3.2 s |
| 00:14.80 to 00:17.70 | Captured moment text static | about 2.9 s |
| 00:17.80 to 00:21.57 | Canvas no geometry static (worst hold, content is an absence message) | about 3.8 s |
| 00:22.20 to 00:25.60 | Ask empty conversation static | about 3.4 s |
| 00:25.90 to 00:31.70 | Ask answered static (longest hold, answer only needs about 2.5 to 2.7 s of reading time) | about 5.8 s |
| 00:32.00 to 00:36.20 | Settings Reasoning model static | about 4.2 s |
| 00:36.60 to 00:38.60 | Settings Capture static (borderline, length is acceptable) | about 2.0 s |
| 00:39.40 to 00:42.90 | Today outro static | about 3.5 s |

## Best poster frame

Primary recommendation: raw 00:01.00 (Today hero). The hero frame is static from 00:00.00 to 00:02.43, so 00:01.00 avoids first frame encoding artifacts while keeping identical content.

Why: sidebar Seen logo and full nav are sharp, the large "Good afternoon." headline fills the upper frame, "TODAY'S ATTENTION" with 1m tracked time sits below, and the Right Now redaction card is visible at full size. It communicates the product in one frame with no loading state, no modal blur, and no limitation text. Downside to note: the bottom cards are cropped by the frame edge in the source recording, so a poster crop should favour the top two thirds.

Alternate poster if the post must show Ask: raw 00:26.50, the answered Ask screen. It shows the question, the Seen input placeholder, and the retrieval answer in one frame, but its first line ("no model is configured...") is a limitation statement, so it is the weaker marketing frame.

## Branding and data issues found

Branding issues: none found at any inspected timestamp. Koi strings: none found at any inspected timestamp.

Data issues: none found at any inspected timestamp. No real looking name outside the seeded Harborlight cast, no email address, no usable token or key, and no personal filesystem path is visible. Benign on screen items noted for the record, with timestamps: masked api key `sk-...` and public base URL at 00:32.00 to 00:36.20, generic `~/.seen/config.json` hint at 00:32.00 to 00:36.20, generic `agent/windows/install.ps1` path at 00:36.40 to 00:38.60, short thread label `7cc487` at 00:25.90 to 00:31.70, and truncated `example.com` at the bottom edge at 00:00.00 to 00:02.43.

Separate content problem (not branding or data): Canvas segment 00:17.70 to 00:21.57 shows "no geometry" instead of a control map. See section (d) above.

## Final cut target duration recommendation

Target: about 18 seconds final runtime (range 17 to 20 seconds), down from 42.9 seconds raw.

Basis: the keep ranges in the segment table sum to about 17.5 seconds of raw footage. With consistent editor fades or hard cuts replacing the four white flashes, the finished file lands near 18 seconds. Suggested allocation: Today hero 1.4 s, Timeline 2.0 s, Search empty tail plus results 2.6 s, drawer slide plus text moment 2.2 s, Ask empty plus submit plus answered 4.4 s, Settings Model plus Capture 3.4 s, Today outro 1.5 s. Canvas contributes 0 seconds in the recommended cut. Keeping the optional Canvas limitation beat (1.2 s) raises the target to about 19 seconds and requires narration that frames it as a limitation.

If a narrated version needs more reading time, allow each static hold a maximum of 2.5 seconds and cap the finished runtime at about 24 seconds. Do not restore the full holds listed under Dead air.

## Editor cut list (in order)

1. Keep 00:00.00 to 00:01.40 (Today hero).
2. Cut white flash 00:02.43 to 00:02.63. Hard cut or fade to Timeline.
3. Keep 00:02.90 to 00:04.90 (Timeline).
4. Cut white flash 00:07.27 to 00:07.50.
5. Keep 00:10.20 to 00:11.00 (Search empty tail), then 00:11.30 to 00:13.10 (results).
6. Keep 00:14.50 to 00:16.70 (drawer slide into text moment).
7. Cut Canvas 00:17.70 to 00:21.57 (no geometry). Optional limitation beat 00:17.80 to 00:19.00 only with explicit limitation framing.
8. Cut white flash 00:21.57 to 00:21.70 if any Canvas tail is kept, otherwise cut straight from text moment to Ask.
9. Keep 00:22.00 to 00:23.30 (Ask empty), 00:25.60 to 00:25.90 (submit beat), 00:25.90 to 00:28.60 (answered). Never cut away before 00:25.90.
10. Keep 00:32.00 to 00:33.70 (Settings Model), then 00:36.40 to 00:38.10 (Settings Capture).
11. Cut white flash 00:38.60 to 00:38.87.
12. Keep 00:39.40 to 00:40.90 (Today outro), then fade out or end card.
