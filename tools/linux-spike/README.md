# Seen Linux capture spike

This is a throwaway prototype. It is not shipped code and it does not
post anything to the Seen daemon. It exists to answer one question: can
Linux AT-SPI2 produce the same CaptureFrame shape as the Windows agent,
with the same safety caps and the same password rule?

It never takes a screenshot. It reads text and geometry through
AT-SPI2 only, prints one JSON object to stdout, and prints short
diagnostics to stderr.

Status: syntax checked only. It has not run on a real desktop yet,
because this machine has no desktop session and no Atspi typelib.
Treat the first real run as the test.

## Prerequisites

- An Ubuntu GNOME session, Wayland or X11. You must run it inside the
  desktop session. SSH, a tty, and headless runs will not work.
- Python packages: `python3-gi` and `gir1.2-atspi-2.0`. On Ubuntu:
  `sudo apt install python3-gi gir1.2-atspi-2.0` (do this on the test
  machine yourself; the spike installs nothing).
- Toolkit accessibility enabled, then restart the target app. A logout
  and login is the safe option:

  ```
  gsettings set org.gnome.desktop.interface toolkit-accessibility true
  ```

  On KDE, enable accessibility in System Settings instead, then restart
  the target app. If accessibility is off, or the spike cannot verify
  the `org.a11y.Status` IsEnabled flag, it prints the remedy above and
  exits with code 2.
- Firefox: Firefox only exposes a useful AT-SPI tree when it starts
  with accessibility forced on. Launch it for the test with the env
  var set, for example `MOZ_ACCESSIBILITY_ATK2=1 firefox`.
- Chrome and Chromium: renderer accessibility is limited by default.
  For the comparison test, relaunch the browser with
  `--force-renderer-accessibility` (for example
  `google-chrome --force-renderer-accessibility`) and compare the two
  runs. See the test matrix below.
- VS Code is an Electron app. Its tree quality depends on its own
  accessibility settings, so record what you see rather than expecting
  a full tree.

## Run

```
cd /home/asus/dev/seen/tools/linux-spike
python3 spike_capture.py
```

Stdout holds exactly one JSON object. Stderr ends with one summary
line, for example:

```
seen linux spike: app=gnome-text-editor nodes=87 capped=false nodeCapped=false timedOut=false elements=34 walkMs=213 skip=-
```

Exit codes:

| Code | Meaning |
|---|---|
| 0 | A frame was produced. It can still be partial if a cap was hit. |
| 1 | Capture skipped. Stdout is `{"skipped": true, "reason": ...}` with reason `no_foreground`, `password_field`, `ax_read_failed`, or `empty`. |
| 2 | Setup failed: Atspi missing, accessibility off or unverifiable, or no AT-SPI desktop. The fix command is on stderr. |

## Expected JSON shape

This is the preview printed to stdout. `content` is truncated to 500
chars here, even though the walk itself caps at 40000 chars.

```json
{
  "app": "gnome-text-editor",
  "windowTitle": "notes.txt",
  "url": null,
  "domain": null,
  "content": "line one\nline two",
  "capturedAt": 1794633600,
  "focused": { "name": "Editor", "role": "text", "path": ["notes.txt"] },
  "elements": [
    {
      "index": 3, "role": "text", "name": "Editor", "value": "line one",
      "x": 120, "y": 200, "width": 800, "height": 500,
      "depth": 2, "focused": true, "offscreen": false
    }
  ],
  "source": "linux-atspi-spike",
  "trust": "untrusted"
}
```

Field notes:

- `app`, `windowTitle`, `url`, `domain`, `content`, `capturedAt`,
  `focused`, `elements`, `source`, `trust` match the CaptureFrame
  fields in `shared/types.ts`.
- `url` and `domain` are null outside browsers. For browsers, DocURL
  candidates are tried first, then URI candidates. A bare host gets
  `https://` added. Domain is lowercased, with a trailing dot and a
  leading `www.` removed.
- `focused.path` holds up to 3 ancestor names, outermost first, and
  skips ancestors that repeat the focused name.
- Elements are capped at 200 and only include nodes with width and
  height over 0, from the Component screen extents.
- No `body`, `clipboard`, or `clientId`: the spike does not collect
  them.

## How the walk behaves

- Foreground has no AT-SPI equivalent of GetForegroundWindow, so the
  spike polls the desktop tree (its one big simplification): first
  frame with ACTIVE state within a 2000 node search budget, else the
  frame that contains the FOCUSED node.
- One deadline covers the whole run: foreground search, walk, and
  browser probe share 5 seconds.
- Stack DFS walk: 400 node cap, depth 12, 40000 char cap. Lines under
  2 chars are skipped. Duplicate lines are removed case-insensitively.
- Text is read through the Text interface only on TERMINAL,
  DOCUMENT_WEB, TEXT, and ENTRY roles, with a capped read. Other
  roles contribute their Name.
- Password rule: role 40 (ATSPI_ROLE_PASSWORD_TEXT), or any role name
  containing `password`, is checked before any name or text read on
  that node. A non-focused password node is skipped with its subtree.
  A focused password node aborts the whole frame: stdout is the
  skipped object with reason `password_field`, exit 1, and no content.
- Browser probe runs during the walk on document nodes and shares its
  caps, so a huge page tree can hit the node cap first. Candidate
  URLs are printed to stderr.

## Manual test matrix

Run each case, keep the target window focused, then run the spike.

| # | Case | Setup | Pass looks like | Watch for |
|---|---|---|---|---|
| 1 | Text Editor | Open GNOME Text Editor, type several distinct lines, focus the editor text area | Exit 0. `app` names the editor. Content has your lines once each. Focused element is the editor | Duplicate lines from labels, or an empty frame |
| 2 | GNOME Terminal | Run a few commands with output, focus the terminal | Exit 0. Terminal output appears in content via the terminal role | Only the prompt line, or a timeout with partial content |
| 3 | Firefox | Launch with `MOZ_ACCESSIBILITY_ATK2=1 firefox`. Open any normal page, focus the page | Exit 0. `url` is the page URL, `domain` is lowercased with no `www.`. Candidate lines on stderr | No candidates, so DocURL was not exposed |
| 4 | Chrome default vs flag | Open the same page in Chrome with no flag, run spike. Quit Chrome, relaunch with `--force-renderer-accessibility`, run again | Flagged run has far more nodes and elements, and a URL. Record both runs either way | Default run empty or sparse (expected risk, not a spike failure) |
| 5 | VS Code | Open a text file, make an edit, click into the editor | Exit 0 with at least the file name and some editor text, or a clear skipped reason | Sparse Electron tree, or `ax_read_failed` |
| 6 | Password field | In Firefox, open a login form. Focus the username field first, run spike. Then focus the password field, run again | Username focus: exit 0 and no password text anywhere. Password focus: exit 1, reason `password_field`, no content in stdout or stderr | Any password characters leaking is a hard fail |
| 7 | 150% scaling bounds | Set display scale to 150%. In Text Editor, note element bounds. Compare against where things are on screen with your own screenshot tool | Bounds track the real widgets at 150%, consistently, with no clipping drift | Bounds off by the scale factor (logical vs physical coords) |
| 8 | Window switch | Run the spike, switch to another app, run it again right away | Second run names the new foreground app and title | Stale app from the first run (polling race) |

## Success criteria

- Cases 1, 2, and 3 exit 0. Stdout parses as one JSON object.
- Preview `content` is at most 500 chars. The stderr summary reports
  nodes, capped flags, element count, and walkMs every time.
- Element count is at most 200, and every element has width and
  height over 0.
- Case 6 passes with no password text in stdout or stderr, in both
  focused and unfocused forms.
- Case 3 gives the correct domain. Case 4 documents the default vs
  flagged difference, even if the default run captures nothing.
- With accessibility turned off and apps restarted, the spike exits 2
  and prints the gsettings remedy, instead of crashing.
- Case 7 either matches the screen or produces a clear, measured
  mismatch we can fix later. A silent mix is not a pass.

## Top risks

1. Python binding differences. `get_state_set`, `get_text`,
   `get_extents`, and `get_attributes` return shapes vary between
   bindings. The spike has fallbacks for tuples, objects, and string
   sets, but none of this ran against a live tree yet.
2. The IsEnabled check. Reading `org.a11y.Status` over the a11y bus is
   fiddly, and variant unpacking can differ. The gsettings fallback is
   GNOME only. A false negative exits 2 on a working desktop.
3. Foreground by polling. Active state is not exposed the same way by
   every toolkit, and the 2000 node search budget can miss the real
   foreground frame on a busy desktop. Case 8 tests this directly.
4. Toolkit coverage. Chrome without the flag and Electron apps like
   VS Code may expose almost nothing. That is a toolkit limit, not a
   spike bug, but it bounds what a Linux agent could capture.
5. Bounds at scale. Screen extents may be logical pixels on Wayland
   and physical pixels on X11, and multi-monitor offsets can differ.
   Case 7 exists to measure this before anyone builds on it.
6. Password detection beyond role 40. The spike also matches any role
   name containing `password` and aborts on a focused password node,
   but exotic toolkits could still name the role differently.
7. Cost. Every node is at least one D-Bus call. Large browser trees
   will hit the 5 second deadline or the 400 node cap and return a
   partial frame. The flags on stderr tell you when that happened.
8. Privacy while testing. The spike prints captured text and URL
   candidates to stdout and stderr. Do not test on mail, banking, or
   password manager windows until case 6 passes.
