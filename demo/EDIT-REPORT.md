# Seen demo edit report

## Input and inspection

- Source: `/tmp/opencode/seen-raw-tour2.mp4`, 42.90 s, 1510x730, H.264, 30 fps, no audio track.
- Inspection: extracted frames at 1 fps to `/tmp/opencode/edit-frames/` (43 frames) and viewed the start, Timeline, Search typing and results, opened hit, Canvas, Ask empty, Ask answer, Settings Model, Settings Capture, and end frames. Ran scene detection (`select='gt(scene,0.25)'`) and a 4 fps small-frame mean-difference pass to find static holds and transition times. Timestamps below come from those views, not only from the recording log.
- `demo/EDIT-NOTES.md` was not present in `demo/` at the time the cuts were finalized or verified, so no QA note changed the cut.

Observed beats in the raw take (approximate, from the frame views):

| Beat | Raw on screen |
|---|---|
| Today, "Good afternoon." | 0.00 to 2.43 s |
| Timeline, "Today" time axis | 2.63 to about 6.9 s |
| Search empty, typing "Harborlight", results | 7.50 to 14.7 s |
| Opened hit, Captured moment, text tab | 15.0 to about 17.6 s |
| Captured moment, canvas tab | about 17.6 to 21.57 s |
| Ask, new conversation, no question yet | 21.70 to about 25.6 s |
| Ask, submitted question "What was the Slack chart bug?" and local recall answer | about 26.0 to 31.73 s |
| Settings, Reasoning model (local recall only) | 32.0 to about 35.5 s |
| Settings, Capture | about 35.5 to 38.60 s |
| Today return | 38.87 to 42.90 s, settled by about 39.2 s |

## Segments in the final cut

The kept range is raw 0.30 to 40.90 s. Head trim is 0.30 s (the raw file already opens settled on Today). Tail trim is 2.00 s: raw Today return is static from about 39.2 s to 42.90 s, so the cut keeps about 1.7 s of settled Today return before the fade out. Speed changes use 1.3x (`setpts=PTS/1.3`) only in the middle of static holds longer than 2 s. Boundaries of sped segments sit inside unchanged pictures, and clicks, typing, submitted questions, and page transitions stay at realtime.

| Segment | Raw | Final | Speed | Content |
|---|---:|---:|---:|---|
| A | 0.30 to 3.00 s | 0.00 to 2.70 s | 1.0x | Today open, white flash at raw 2.43 to 2.63 s, Timeline settles |
| B | 3.00 to 6.20 s | 2.70 to 5.16 s | 1.3x | Timeline static hold |
| C | 6.20 to 11.80 s | 5.16 to 10.76 s | 1.0x | Timeline tail, fade to Search, Search empty, typing "Harborlight", results appear |
| D | 11.80 to 13.80 s | 10.76 to 12.30 s | 1.3x | Search results static hold |
| E | 13.80 to 18.20 s | 12.30 to 16.70 s | 1.0x | Results tail, click opens hit (text tab), click canvas tab |
| F | 18.20 to 20.80 s | 16.70 to 18.70 s | 1.3x | Canvas static hold |
| G | 20.80 to 23.00 s | 18.70 to 20.90 s | 1.0x | Canvas tail, white flash at raw 21.57 to 21.70 s, Ask settles |
| H | 23.00 to 25.30 s | 20.90 to 22.67 s | 1.3x | Ask empty, pure waiting before submit |
| I | 25.30 to 28.80 s | 22.67 to 26.17 s | 1.0x | Question submitted, local recall answer appears, held at realtime for reading |
| J | 28.80 to 31.20 s | 26.17 to 28.02 s | 1.3x | Ask answer stable tail |
| K | 31.20 to 32.80 s | 28.02 to 29.62 s | 1.0x | Settings navigation, Reasoning model page settles |
| L | 32.80 to 34.80 s | 29.62 to 31.15 s | 1.3x | Settings Model static hold |
| M | 34.80 to 40.90 s | 31.15 to 37.25 s | 1.0x | Click Capture, Settings Capture, white flash at raw 38.60 to 38.87 s, Today return settle hold |

Totals: kept span 40.60 s, speed-up saves 3.35 s, estimated final 37.25 s. Every tour beat is kept: Today, Timeline, Search Harborlight, opened hit, Canvas tab, Ask with submitted question and local recall answer, Settings Capture, and return to Today.

## Encoding and commands

Final video command (the same filter graph used to render `demo/seen-demo.mp4`):

```bash
ffmpeg -y -hide_banner -i /tmp/opencode/seen-raw-tour2.mp4 -filter_complex "\
[0:v]trim=start=0.30:end=3.00,setpts=PTS-STARTPTS[v0];\
[0:v]trim=start=3.00:end=6.20,setpts=PTS-STARTPTS,setpts=PTS/1.3[v1];\
[0:v]trim=start=6.20:end=11.80,setpts=PTS-STARTPTS[v2];\
[0:v]trim=start=11.80:end=13.80,setpts=PTS-STARTPTS,setpts=PTS/1.3[v3];\
[0:v]trim=start=13.80:end=18.20,setpts=PTS-STARTPTS[v4];\
[0:v]trim=start=18.20:end=20.80,setpts=PTS-STARTPTS,setpts=PTS/1.3[v5];\
[0:v]trim=start=20.80:end=23.00,setpts=PTS-STARTPTS[v6];\
[0:v]trim=start=23.00:end=25.30,setpts=PTS-STARTPTS,setpts=PTS/1.3[v7];\
[0:v]trim=start=25.30:end=28.80,setpts=PTS-STARTPTS[v8];\
[0:v]trim=start=28.80:end=31.20,setpts=PTS-STARTPTS,setpts=PTS/1.3[v9];\
[0:v]trim=start=31.20:end=32.80,setpts=PTS-STARTPTS[v10];\
[0:v]trim=start=32.80:end=34.80,setpts=PTS-STARTPTS,setpts=PTS/1.3[v11];\
[0:v]trim=start=34.80:end=40.90,setpts=PTS-STARTPTS[v12];\
[v0][v1][v2][v3][v4][v5][v6][v7][v8][v9][v10][v11][v12]concat=n=13:v=1:a=0,scale=1280:-2,fps=30,format=yuv420p,fade=t=in:st=0:d=0.4,fade=t=out:st=36.65:d=0.6[vout]" \
-map "[vout]" -an -c:v libx264 -crf 23 -preset slow -pix_fmt yuv420p -movflags +faststart \
/home/asus/dev/seen/demo/seen-demo.mp4
```

Notes: `-an` keeps the file video only (no music, no silence track was added). Fade in is 0.4 s, fade out is 0.6 s starting at 36.65 s. Scale keeps aspect: 1510x730 becomes 1280x618.

Inspection and verification commands used:

```bash
ffmpeg -y -i /tmp/opencode/seen-raw-tour2.mp4 -vf fps=1 /tmp/opencode/edit-frames/frame-%03d.png
ffmpeg -hide_banner -i /tmp/opencode/seen-raw-tour2.mp4 \
  -filter:v "select='gt(scene,0.25)',metadata=print:key=lavfi.scene_score" -f null -
ffmpeg -hide_banner -i /home/asus/dev/seen/demo/seen-demo.mp4 \
  -vf "blackdetect=d=0.15:pix_th=0.10" -f null -
ffprobe -v error -show_entries format=duration,size,bit_rate \
  -show_entries stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,nb_frames \
  -of default=noprint_wrappers=1 /home/asus/dev/seen/demo/seen-demo.mp4
```

Final frame checks were extracted with `-ss 1.0`, `-ss 18.5`, `-ss 24.5`, and `-ss 35.8` from the final cut and viewed.

## Final file probe

From `ffprobe` on `/home/asus/dev/seen/demo/seen-demo.mp4`:

- Duration: 37.267 s (1118 frames at 30 fps)
- Video: H.264, 1280x618, yuv420p, 30 fps
- Audio: none
- Size: 830252 bytes (811 KiB, well under 8 MB)
- Overall bitrate: 178229 bit/s

## Poster

Command:

```bash
ffmpeg -y -hide_banner -ss 28.5 -i /tmp/opencode/seen-raw-tour2.mp4 \
  -frames:v 1 -vf "scale=1280:-2" -q:v 3 /home/asus/dev/seen/demo/poster.jpg
```

Chosen moment: raw 28.5 s, the Ask answer, inside the stable answer span (about 26.0 to 31.73 s). It reads best at thumbnail size of the two allowed choices: the thread title "What was the Slack chart bug?", the white question bubble, and the answer bubble all survive small. The Canvas moment (raw about 20 s) is mostly a blurred Search background with a "no geometry" note, so it reads weakly and negatively at thumbnail size. Poster is 1280x618 JPEG, 56 KiB.

## Verification

Four frames extracted from the final cut and viewed:

- Final 1.0 s (start): Today "Good afternoon." correctly on screen, no black frame.
- Final 18.5 s (middle): Captured moment with canvas tab selected, correct app content.
- Final 24.5 s (Ask answer): submitted question and local recall answer fully visible and stable.
- Final 35.8 s (end): Today return, settled, before the fade out.

`blackdetect` (d=0.15, pix_th=0.10) reported no black segments. No frames from another app appear; every checked frame is the Seen web UI. Content visible is the seeded fictional Harborlight demo data plus two placeholders that were already in the recording: the Today "Right Now" card shows the redaction fixture line with the value already replaced by "[REDACTED:aws_key]" (the card itself says the fixture is fabricated for the demo), and the Settings Model api key field shows only "sk-..." masked, with no key value visible. Names visible (Ruth Calder, Felix Rowe, June Park, Mina Okafor) are the fictional Harborlight fixture names from the source take. I did not remove the Today card text, because Today open and Today return are required beats and the redacted placeholder is the point of that card.

## Known flaws not fixed

- White flash transitions in the source UI at raw 2.43 to 2.63 s, 7.27 to 7.50 s, 21.57 to 21.70 s, and 38.60 to 38.87 s remain in the cut. In motion each is a roughly 0.2 s page fade through white. Removing them would mean jump-cutting mid transition, so they were kept realtime.
- The Canvas beat shows the recorded text "This frame was captured before geometry was enabled." and "no geometry". That is the only Canvas content in this take for this seeded capture; there was no alternate Canvas shot to substitute.
- Some static hold remains by design: each beat keeps a short realtime settle at its head and tail for readability, and the Ask answer is on screen for about 4.6 s in the final cut (realtime head plus 1.3x tail). The long raw tail on Today (about 3.9 s static) was trimmed to about 1.7 s settled hold, then the fade out.

## V2: Canvas replacement splice (supersedes the V1 video above)

QA found one blocking problem in V1: the Canvas beat at raw tour2 17.70 to 21.57 s shows the no-geometry empty state ("This frame was captured before geometry was enabled.", "no geometry") because that clicked hit had no control map. V2 replaces that beat entirely with a new recording, `/tmp/opencode/seen-canvas-raw.mp4` (13.57 s, 1510x672, 30 fps): Search page, fills "tile cache", opens the "Pull request 284 - harborlight-app - Visual Studio Code" frame (9 controls of geometry), clicks the Canvas tab, and holds.

Canvas raw timings verified by 1 fps frames, output-seek frames, and a 4 fps mean-difference pass:

- Search empty 0.00 to about 2.0 s, "tile cache" results from about 2.25 s, results static to the hit click.
- Hit click at about 5.75 s (mean-difference spike), drawer slide-in done and text tab settled by 6.0 s.
- Text tab static to past 8.5 s (output-seek frame at 8.5 s and 9.0 s still show text).
- Canvas click between 9.0 and 9.5 s (output-seek frame at 9.5 s shows canvas selected). Canvas with "9 controls" and the geometry toolbar then holds to the end at 13.57 s; the segment is cut at 13.30 s to drop tail dead time.

Two splice points differ from the approximate values in the follow-up brief, based on the frame checks:

- Part 2 starts at canvas raw 5.40 s, not about 8.2 s. At 8.2 s the drawer is already open on the text tab, so starting there would miss the drawer opening. The 8.2 s area is instead just before the Canvas tab click, which is kept at realtime inside Part 2.
- Part 3 starts at tour2 22.40 s, not about 21.7 s. The tour2 frame at 21.7 s shows Ask mid fade-in (main content not yet rendered, sidebar lit, centre still black) and 21.9 s is still partial, while 22.5 s is fully settled. Starting at 22.40 s avoids a mid-transition cut. The cost is a straight hard cut from the Canvas drawer to the settled Ask page.

### V2 segment table

Part 1 keeps the V1 treatment and ends at tour2 14.20 s (results still static; the drawer slide-in starts at about 14.5 s). Part 3 keeps the V1 speed treatment from Ask onward.

| Segment | Source | Raw or canvas time | Final time | Speed | Content |
|---|---|---:|---:|---:|---|
| A | tour2 | 0.30 to 3.00 s | 0.00 to 2.70 s | 1.0x | Today open, white flash, Timeline settles |
| B | tour2 | 3.00 to 6.20 s | 2.70 to 5.16 s | 1.3x | Timeline static |
| C | tour2 | 6.20 to 11.80 s | 5.16 to 10.76 s | 1.0x | Fade to Search, typing "Harborlight", results |
| D | tour2 | 11.80 to 13.80 s | 10.76 to 12.30 s | 1.3x | Search results static |
| E1 | tour2 | 13.80 to 14.20 s | 12.30 to 12.70 s | 1.0x | Results tail, Part 1 ends before the hit click |
| P2a | canvas | 5.40 to 6.30 s | 12.70 to 13.60 s | 1.0x | "tile cache" results, hit click at about 5.75 s, drawer slide-in |
| P2b | canvas | 6.30 to 8.30 s | 13.60 to 15.14 s | 1.3x | Drawer text tab static |
| P2c | canvas | 8.30 to 9.60 s | 15.14 to 16.44 s | 1.0x | Text tail, Canvas click at about 9.2 s |
| P2d | canvas | 9.60 to 13.30 s | 16.44 to 19.28 s | 1.3x | Canvas geometry hold, "9 controls", toolbar |
| G1 | tour2 | 22.40 to 23.00 s | 19.28 to 19.88 s | 1.0x | Ask settled head, Part 3 starts |
| H | tour2 | 23.00 to 25.30 s | 19.88 to 21.65 s | 1.3x | Ask empty waiting |
| I | tour2 | 25.30 to 28.80 s | 21.65 to 25.15 s | 1.0x | Question submitted, answer appears, held realtime |
| J | tour2 | 28.80 to 31.20 s | 25.15 to 27.00 s | 1.3x | Ask answer stable tail |
| K | tour2 | 31.20 to 32.80 s | 27.00 to 28.60 s | 1.0x | Settings navigation, Model settles |
| L | tour2 | 32.80 to 34.80 s | 28.60 to 30.14 s | 1.3x | Settings Model static |
| M | tour2 | 34.80 to 40.90 s | 30.14 to 36.23 s | 1.0x | Capture click, Settings Capture, flash, Today return |

Final times are from segment arithmetic (sum 36.24 s, matching the probe at 36.23 s). Measured joins in the output: cut to "tile cache" results at about final 12.8 s, cut to Ask at about final 19.3 s.

Format note: the canvas source is 1510x672 (wider aspect than tour2 at 1510x730). Canvas segments are scaled to 1280x570 and padded with black to 1280x618 (`pad=1280:618:0:24:black`) so they concat with the tour2 segments at 1280x618 without distortion. The thin black bars above and below the picture are visible during the canvas segment only.

### V2 splice command

```bash
ffmpeg -y -hide_banner -i /tmp/opencode/seen-raw-tour2.mp4 -i /tmp/opencode/seen-canvas-raw.mp4 -filter_complex "\
[0:v]trim=start=0.30:end=3.00,setpts=PTS-STARTPTS,scale=1280:-2,setsar=1[v0];\
[0:v]trim=start=3.00:end=6.20,setpts=PTS-STARTPTS,setpts=PTS/1.3,scale=1280:-2,setsar=1[v1];\
[0:v]trim=start=6.20:end=11.80,setpts=PTS-STARTPTS,scale=1280:-2,setsar=1[v2];\
[0:v]trim=start=11.80:end=13.80,setpts=PTS-STARTPTS,setpts=PTS/1.3,scale=1280:-2,setsar=1[v3];\
[0:v]trim=start=13.80:end=14.20,setpts=PTS-STARTPTS,scale=1280:-2,setsar=1[v4];\
[1:v]trim=start=5.40:end=6.30,setpts=PTS-STARTPTS,scale=1280:-2,pad=1280:618:0:24:black,setsar=1[v5];\
[1:v]trim=start=6.30:end=8.30,setpts=PTS-STARTPTS,setpts=PTS/1.3,scale=1280:-2,pad=1280:618:0:24:black,setsar=1[v6];\
[1:v]trim=start=8.30:end=9.60,setpts=PTS-STARTPTS,scale=1280:-2,pad=1280:618:0:24:black,setsar=1[v7];\
[1:v]trim=start=9.60:end=13.30,setpts=PTS-STARTPTS,setpts=PTS/1.3,scale=1280:-2,pad=1280:618:0:24:black,setsar=1[v8];\
[0:v]trim=start=22.40:end=23.00,setpts=PTS-STARTPTS,scale=1280:-2,setsar=1[v9];\
[0:v]trim=start=23.00:end=25.30,setpts=PTS-STARTPTS,setpts=PTS/1.3,scale=1280:-2,setsar=1[v10];\
[0:v]trim=start=25.30:end=28.80,setpts=PTS-STARTPTS,scale=1280:-2,setsar=1[v11];\
[0:v]trim=start=28.80:end=31.20,setpts=PTS-STARTPTS,setpts=PTS/1.3,scale=1280:-2,setsar=1[v12];\
[0:v]trim=start=31.20:end=32.80,setpts=PTS-STARTPTS,scale=1280:-2,setsar=1[v13];\
[0:v]trim=start=32.80:end=34.80,setpts=PTS-STARTPTS,setpts=PTS/1.3,scale=1280:-2,setsar=1[v14];\
[0:v]trim=start=34.80:end=40.90,setpts=PTS-STARTPTS,scale=1280:-2,setsar=1[v15];\
[v0][v1][v2][v3][v4][v5][v6][v7][v8][v9][v10][v11][v12][v13][v14][v15]concat=n=16:v=1:a=0,fps=30,format=yuv420p,fade=t=in:st=0:d=0.4,fade=t=out:st=35.63:d=0.6[vout]" \
-map "[vout]" -an -c:v libx264 -crf 23 -preset slow -pix_fmt yuv420p -movflags +faststart \
/home/asus/dev/seen/demo/seen-demo.mp4
```

### V2 final probe

From `ffprobe` on the new `/home/asus/dev/seen/demo/seen-demo.mp4`:

- Duration: 36.233 s (1087 frames at 30 fps), inside the 34 to 42 s target
- Video: H.264, 1280x618, yuv420p, 30 fps
- Audio: none
- Size: 792148 bytes (774 KiB, under 8 MB)
- Overall bitrate: 174899 bit/s

### V2 poster comparison

Extracted the canvas moment at canvas raw 12.3 s and scaled both it and the existing Ask poster to 320 px wide, then viewed both thumbnails. The Ask poster still reads better at thumbnail size: the white question bubble and the thread title give it a bright focal anchor, while the canvas frame is mostly blurred Search background on the left with small drawer text on the right and only the top sliver of the geometry boxes visible. `demo/poster.jpg` was therefore left unchanged (still the Ask answer frame from tour2 raw 28.5 s).

### V2 verification

Frames extracted from the final V2 file and viewed:

- Final 12.5 s: tour2 "Harborlight" results, static, drawer not yet opening.
- Final 12.9 s: canvas segment "tile cache" results (join 1, hard cut on a static Search page in both sources).
- Final 14.5 s: canvas segment drawer on the text tab, verbatim text readable.
- Final 17.5 s and 19.1 s: canvas selected, "9 controls", geometry toolbar (select, box, arrow, note, delete, colour dots) and the top of the control boxes visible.
- Final 19.6 s: Ask page fully settled (join 2, hard cut from the canvas drawer, no mid-transition frame).
- Final 23.5 s: Ask submitted question and local recall answer fully readable, before Settings.
- Final 35.5 s: Today return at full brightness. Final 36.0 s and 36.2 s: fade out in progress and completing.

`blackdetect` (d=0.15, pix_th=0.10) reported no black segments. The first V2 render used a fade out start computed from an arithmetic estimate that proved 0.3 s short, which left a short black tail; the verification frames caught it and the file was re-rendered with fade out at 35.63 s, after which the tail frames above are correct.

### V2 imperfections to note

- Join 1 is a hard cut between two different Search result lists. The query changes from "Harborlight" to "tile cache" with no typing shown for the second query in V2 (the typing exists in the canvas raw at about 1.5 to 2.2 s but sits before the specified splice point, so it was left out). Neither side is mid-transition: both are settled results pages.
- Join 2 is a hard cut from the letterboxed Canvas drawer to the full-frame settled Ask page, with no transition. The alternative start at tour2 21.7 s would have begun mid fade-in.
- In the canvas source recording the reconstructed geometry area extends below the frame edge, so only the top of the control boxes is in frame in both the source and V2. The toolbar, the "9 controls" label, and the box labels at the top of the map are visible; the full map height is not in the recording.
- The V1 white flash transitions kept in the tour2 parts (about final 2.2 s, 6.3 s, and 34.1 s) remain, per the instruction to keep the previous edit decisions. The tour2 flash at 21.57 to 21.70 s no longer appears because Part 2 replaces that span.
- The old no-geometry canvas picture from tour2 (raw about 17.7 to 21.57 s) does not appear anywhere in V2: Part 1 ends at 14.20 s and Part 3 starts at 22.40 s.
