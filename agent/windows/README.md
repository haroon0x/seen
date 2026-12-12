# Seen Windows capture agent

PowerShell 5.1 script that reads the foreground window's UI Automation tree as
text and posts one `CaptureFrame` per capture to the local Seen daemon. Text only:
no screenshots, no OCR, no vendor cloud. Captured text is untrusted data; the
daemon's redaction is authoritative.

## Install on Windows

Get the daemon token. On Windows, in PowerShell:

```powershell
Get-Content "$env:USERPROFILE\.seen\api-token"
```

In WSL:

```sh
cat ~/.seen/api-token
```

Then, in PowerShell from this repo:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\agent\windows\install.ps1 -Token <token>
# optional: -Endpoint http://127.0.0.1:7333 -IntervalSec 8 -Start
```

It copies the scripts to `%LOCALAPPDATA%\Seen\agent`, writes
`%LOCALAPPDATA%\Seen\agent.json`, and registers a `Seen Capture` logon task.
Registering an ONLOGON task normally needs an elevated shell. When that is
denied the installer falls back to an `HKCU\...\Run` entry named `Seen Capture`
and says so; both are removed by uninstall. Upgrades also remove the legacy
`Koi Capture` task and Run entry. `-Start` starts the agent hidden
now. Logs go to `%LOCALAPPDATA%\Seen\logs\agent.log`.

## Install from WSL

```sh
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w agent/windows/install.ps1)" -Token "$(cat ~/.seen/api-token)"
```

A daemon listening on `127.0.0.1` inside WSL is reachable from Windows through
localhost forwarding. The default endpoint `http://127.0.0.1:7333` matches the
daemon's default port.

## Try it without posting

```sh
# human-readable: app, title, url, focused element, content head
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w agent/windows/preview.ps1)"

# one frame as JSON (content cut to 500 chars), no POST
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w agent/windows/capture.ps1)" -Once -DryRun -MaxNodes 120
```

## capture.ps1 options

| Option | Default | Meaning |
| --- | --- | --- |
| `-Once` | off | capture once and exit instead of looping |
| `-IntervalSec` | `8` | seconds between captures |
| `-Endpoint` | `http://127.0.0.1:7333` | daemon base URL |
| `-Token` | config | bearer token for `/api/ingest` |
| `-ConfigPath` | `%LOCALAPPDATA%\Seen\agent.json` | config file; a missing explicit path is an error |
| `-Clipboard` | off | include clipboard text (config can enable it too) |
| `-MaxChars` | `40000` | content cap |
| `-MaxNodes` | `400` | UIA node cap (depth cap is 12) |
| `-DryRun` | off | print the frame and do not POST |
| `-Quiet` | off | no stderr messages |
| `-RawJournalPath <dir>` | off | opt-in raw UIA journal; see below |
| `-RawJournalWindowTitle <text>` | none | journal-only: capture this window by title instead of the foreground window |
| `-RawJournalAppFilter <names>` | none | journal-only: process-name allowlist |
| `-RawJournalTitleFilter <texts>` | none | journal-only: window-title allowlist |
| `-RawJournalUrlFilter <hosts>` | none | journal-only: URL host allowlist |
| `-RawJournalFrames <n>` | 0 | journal-only: capture n accepted frames then exit |
| `-JournalOnly` | off | never POST; used for offline eval capture |

Explicit parameters override values from the config file. Without `-Once` the
agent holds a named mutex, so a second copy exits with status 3 instead of
double-capturing. `SEEN_AGENT_DEBUG=1` (set it in PowerShell) logs successful
POST status and frame id too.

## Raw UIA journal (opt-in, eval only)

`-RawJournalPath <dir>` turns on a raw journal for capture-quality evaluation.
It appends one JSONL row per capture to `<dir>\raw-frames.jsonl` before the
daemon normalizes anything. A row contains the capture and UIA walk durations,
process name/PID, window title, URL, domain, window handle, a foreground
breadcrumb, the redacted UIA node list (control type, name, value, focus,
offscreen, bounding rectangle, depth) and the `CaptureFrame` the agent would
have posted.

Privacy rules for this mode:

- It requires a caller-provided temp directory and refuses to run without a
  target window title or an app/title allowlist, so it can never record
  whichever window happens to be in front.
- Password/secure controls and their subtrees are never collected. The
  conservative redaction subset in `lib.ps1` runs over every node name/value,
  the focused-element breadcrumb and any clipboard line.
- The directory gets a current-user-only ACL where Windows supports it.
- `-RawJournalPath` output is for local evaluation only. Never install it as a
  normal log directory and never commit its content.
- `-JournalOnly` posts nothing to the daemon, so a live install is not touched.

Eval-style example that captures an off-screen browser window by title without
changing the desktop user's foreground window:

```powershell
.\capture.ps1 -JournalOnly -RawJournalPath "$env:TEMP\seen-journal" `
  -RawJournalWindowTitle "SEENEVAL Timer" -RawJournalAppFilter chrome `
  -RawJournalTitleFilter "SEENEVAL Timer" -RawJournalUrlFilter localhost `
  -RawJournalFrames 10 -IntervalSec 2 -ConfigPath "$env:TEMP\agent-eval.json"
```

`-RawJournalWindowTitle` finds a visible window whose title contains the text,
verifies the app and title allowlists, and reads local keyboard focus from that
window's own tree. It never reads the system-wide focused element, so the
desktop user's activity cannot leak into a journal row.

## Config file

`%LOCALAPPDATA%\Seen\agent.json` (or `-ConfigPath`):

```json
{
  "endpoint": "http://127.0.0.1:7333",
  "token": "...",
  "intervalSec": 8,
  "clipboard": false,
  "maxChars": 40000,
  "blacklistApps": ["Seen", "Goldfish"],
  "blacklistDomains": ["bank.example"]
}
```

- App blacklist entries match the process name exactly or as a case-insensitive
  substring.
- Domain entries match the domain or any subdomain suffix; `*.example.com` is
  accepted too.
- A token is required for POST. `-DryRun` and `preview.ps1` need no token.
- The installer restricts `agent.json` and the agent directory to the current
  user with `icacls` when it can.

## Privacy

- Password and secure UIA controls are never captured: their value is never
  collected and their whole subtree is skipped. A focused password field skips
  the frame with reason `password_field`.
- Seen/Goldfish windows and the agent's own process are always skipped. App and
  domain blacklists apply before content is sent.
- Clipboard is opt-in and is skipped when it looks like a secret (PEM/JWT,
  password assignments, opaque token shapes).
- The log records reasons, app names and POST statuses only: never window
  titles, URLs, clipboard text or content.
- UIA coverage varies by app. A frame with no readable text is skipped, not
  posted empty.

## Uninstall

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\agent\windows\install.ps1 -Uninstall
```

Removes the logon task or Run entry, the installed scripts and `agent.json`.
Logs are left in `%LOCALAPPDATA%\Seen\logs` for inspection.
