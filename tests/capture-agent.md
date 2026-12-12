# Capture agent verification

Manual verification log for the Windows UIA capture agent in `agent/windows/`.
Run from the repo root on the WSL side unless a section says otherwise. This is
a log, not a `bun test`; it exercises Windows PowerShell 5.1 against a local
sink. No captured titles, URLs or content are reproduced below, only counts,
app names, roles and domains.

Environment (2026-11-27):

- Repo: `/home/asus/dev/goldfish-re/seen` (WSL2, Linux 6.18.58.1-microsoft-standard-WSL2)
- Windows: 10.0.26300; PowerShell 5.1.26100.9818 (`powershell.exe`)
- No Seen daemon was listening on 7333. A Bun sink on `127.0.0.1:3798` accepted ingest.
- The shared desktop changed foreground app during the run; each observation
  below names the app that was foreground at that moment.
- Token used for the sink tests: `test` (not a real daemon token).

## 1. Syntax and encoding

```sh
for f in capture lib preview install; do
  win=$(wslpath -w agent/windows/$f.ps1)
  powershell.exe -NoProfile -Command "\$errs = \$null; \$null = [System.Management.Automation.Language.Parser]::ParseFile('$win',[ref]\$null,[ref]\$errs); 'parse_errors=' + \$errs.Count"
done
```

Observed: `parse_errors=0` for `capture.ps1`, `lib.ps1`, `preview.ps1`,
`install.ps1`.

Encoding check (`head -c 3` and `grep -P '[^\x00-\x7F]'`): every `.ps1` starts
with `23 20 4b` (`# K`, no BOM) and has 0 non-ASCII bytes. Scripts use LF line
endings and run under 5.1.

## 2. Dry run (no POST)

```sh
powershell.exe -NoProfile -ExecutionPolicy Bypass \
  -File "$(wslpath -w agent/windows/capture.ps1)" \
  -Once -DryRun -MaxNodes 120 > /tmp/seen-final-dry.json
```

Observed: exit 0, stderr empty, 1190-byte pretty JSON with 10 keys
(`app, windowTitle, url, domain, content, capturedAt, focused, source,
clientId, trust`).

| Field | Observed |
| --- | --- |
| `app` | `brave` |
| `windowTitle` | present, 58 chars (not printed) |
| `url` / `domain` | present / `127.0.0.1` |
| `content` | capped to 500 chars by `-DryRun`, 20 lines |
| `capturedAt` | integer |
| `focused.role` | `Edit` |
| `focused.name` | 41 chars (not printed) |
| `focused.path` | JSON array, 1 ancestor |
| `source` / `trust` | `windows-uia` / `untrusted` |
| `clientId` | 36 chars (machine GUID) |

Earlier runs on a Chrome window produced 5 content lines / 163 chars,
`focused.role=Document`, `focused.path` array length 2, `domain=x.com`.
Dry-run skips print a small JSON object instead of a frame:

```json
{ "skipped": true, "reason": "blacklisted_app" }
```

`preview.ps1` on a non-browser (foreground `herald-desktop`) showed
`URL: (none)`, `Domain: (none)`, 72 tree nodes, 948 content chars, and a focused
`Document` with a 3-entry path. This is the non-browser null-URL path.

## 3. Live POST

Sink used for verification (prints metadata only, never content):

```ts
// /tmp/seen-ingest-server.ts
Bun.serve({
  hostname: "127.0.0.1", port: 3798,
  async fetch(req) {
    if (req.method !== "POST" || new URL(req.url).pathname !== "/api/ingest")
      return new Response("not found", { status: 404 });
    const body = await req.json();
    console.log("POST", JSON.stringify({
      authOk: req.headers.get("authorization") === "Bearer test",
      keys: Object.keys(body).sort(), app: body.app,
      contentChars: body.content.length,
      focusedPathIsArray: Array.isArray(body.focused?.path),
      clientIdLen: body.clientId.length,
    }));
    return Response.json({ frameId: "test", inserted: true, updated: false,
      sightingCount: 1, durationS: 0, redactions: 0 });
  },
});
```

```sh
bun /tmp/seen-ingest-server.ts          # background job
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "\$env:SEEN_AGENT_DEBUG='1'; & '$(wslpath -w agent/windows/capture.ps1)' -Once -Endpoint http://localhost:3798 -Token test -MaxNodes 120"
```

Observed server line:

```text
POST {"authOk":true,"contentType":"application/json; charset=utf-8",
"keys":["app","capturedAt","clientId","content","domain","focused","source","trust","url","windowTitle"],
"app":"brave","contentChars":903,"capturedAtType":"number","focusedPathIsArray":true,
"source":"windows-uia","trust":"untrusted","clientIdLen":36}
```

Exit 0. Debug log (`%LOCALAPPDATA%\Seen\logs\agent.log`) showed:

```text
2026-11-27 12:43:03 DEBUG agent started mode=once intervalSec=8 maxNodes=120 dryRun=False
2026-11-27 12:43:06 DEBUG post status=200 frameId=test
2026-11-27 12:43:06 DEBUG agent stopping
```

Windows `localhost` reached the WSL sink on the first attempt. The installed
loop later posted frames from `explorer`, `chrome` and `brave` (14, 264 and 2191
content chars) over the same route.

## 4. Blacklist path

Foreground was `brave` (pid 17208) when the config was written.

```sh
cat > /tmp/seen-blacklist-final.json <<'EOF'
{
  "endpoint": "http://localhost:3798",
  "token": "test",
  "intervalSec": 8,
  "clipboard": false,
  "maxChars": 40000,
  "blacklistApps": ["brave"],
  "blacklistDomains": []
}
EOF

# no POST expected
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "\$env:SEEN_AGENT_DEBUG='1'; & '$(wslpath -w agent/windows/capture.ps1)' -Once -ConfigPath '$(wslpath -w /tmp/seen-blacklist-final.json)'"

# why it skipped
powershell.exe -NoProfile -ExecutionPolicy Bypass \
  -File "$(wslpath -w agent/windows/capture.ps1)" \
  -Once -DryRun -ConfigPath "$(wslpath -w /tmp/seen-blacklist-final.json)"
```

Observed: non-dry run exit 0; the sink received **no** additional POST; the dry
run printed `{"skipped": true, "reason": "blacklisted_app"}`; debug log line
`skip reason=blacklisted_app app=brave`.

Helper unit checks (18 cases, run from a temp copy of `lib.ps1`) passed:
scheme-less address-bar URLs, http(s)-only URL parsing, `www.`-stripped domains,
app exact/contains/miss matching, domain equal/suffix/wildcard matching, and
clipboard secret detection (prose and URLs allowed; opaque tokens and JWTs
skipped). `FAILURES=0`.

## 5. POST failure handling

Port 3797 was checked free first.

```sh
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "\$env:SEEN_AGENT_DEBUG='1'; & '$(wslpath -w agent/windows/capture.ps1)' -Once -Endpoint http://localhost:3797 -Token test"
```

Observed: exit 0 after 5 s, log contains one line and no captured data:

```text
2026-11-27 12:43:44 ERROR post failed status=0 error=Unable to connect to the remote server
```

The loop path catches the same error and continues to the next sleep.

Invalid config was also checked for log leakage: a malformed file containing a
sentinel token exits `2` with `seen capture: config parse failed`, writes only
`ERROR config parse failed; exiting` to the log, and a search for the sentinel
in the log finds nothing (`LEAK=no`).

## 6. Installer, logon entry and mutex

```powershell
.\agent\windows\install.ps1 -Token test -Endpoint http://localhost:3798 -IntervalSec 8
```

Observed output: agent directory and config under
`C:\Users\asus\AppData\Local\Seen`, scripts copied, ACL `asus:(F)` on
`agent.json` and on each script, `logon : HKCU Run entry "Seen Capture"
(scheduled task needs an elevated install)`, logs path printed.

This session is not elevated, so both `Register-ScheduledTask` and
`schtasks /Create ... /SC ONLOGON` were denied (`Access is denied`); the
installer fell back to the `HKCU\...\Run` value and said so. The scheduled-task
branch is attempted first when the shell has the rights. The installed
`capture.ps1 -Once -DryRun -MaxNodes 80` produced a valid 10-key frame
(`app=chrome`, 264 content chars, `domain=x.com`).

`-Start` launched the installed agent hidden:

```text
pid=16540 "powershell.exe" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\Users\asus\AppData\Local\Seen\agent\capture.ps1"
```

The sink received frames from the loop, so start-at-logon and direct start share
the same command line. While that process held the mutex, a second
`capture.ps1 -Once -DryRun` exited `3` with
`seen capture: another instance is already running`. The process was then
stopped and the mutex released.

Uninstall:

```powershell
.\agent\windows\install.ps1 -Uninstall
```

Observed: Run entry removed, agent directory removed, `agent.json` removed, task
absent (it was never registered), no capture process left; logs kept in
`C:\Users\asus\AppData\Local\Seen\logs`. Running the copied
`%LOCALAPPDATA%\Seen\agent\install.ps1 -Uninstall` also removes everything
cleanly while that copy is executing.

## 7. Not exercised end to end

- Password-field skip: implemented by reading UIA `IsPassword` on every node
  (subtree skipped) and on the focused element plus its ancestors (frame skipped
  as `password_field`, no POST). A controlled password window did not reliably
  hold foreground on this shared desktop, so no end-to-end password frame is
  recorded.
- Clipboard inclusion: requires changing the user clipboard; the secret filter
  is unit-tested but the capture path was not exercised with clipboard enabled.
- Domain blacklist: matcher is unit-tested; the foreground browser was not
  navigated to a blacklisted domain during this run.
