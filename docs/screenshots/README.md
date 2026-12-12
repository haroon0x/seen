# Seen screenshots

Status: no PNG files are in this directory yet. The six stale PNGs that
showed the old brand (`ask.png`, `evidence-canvas.png`, `timeline.png`,
`today.png`, `voice.png`, `wiki.png`) have been deleted. New PNGs are
pending capture on a Windows machine with a real browser. Do not add
placeholder or fabricated PNGs to this directory.

This file is the shot list for that capture session: how to seed the demo
data, how to start the app, and exactly what to capture for each file.

## Prerequisites

Do this on a Windows machine, in a real browser. Do not use a headless
or WSL Chromium for these shots (house rule: no Chromium in WSL).

1. Bun 1.3.14 (the version the README requires). Check with
   `bun --version`.
2. From the repository root in PowerShell:

   ```powershell
   bun install
   bun run build
   ```

3. Seed fictional demo data into a demo home outside the repo:

   ```powershell
   bun scripts/seed-demo.ts --home "$env:TEMP\seen-demo-home"
   ```

   Expected first-run summary:

   ```text
   Frames: 14 inserted, 0 updated, 0 ignored, 1 redactions (14 demo frames attempted)
   ```

   Running the same command again against the same home is safe and
   should report `0 inserted, 14 updated`, because ingest dedupes frames
   by a hash of the surface plus the redacted content. All names and
   content in the seed data are fictional (Project Harborlight, designer
   June Park, engineer Felix Rowe). One terminal frame contains the AWS
   documentation example key shape; ingest redacts it before storage, so
   the stored frame shows `[REDACTED:aws_key]`, never the example value.

   Capture the shots on the same day you seed, or delete the demo home
   and seed again before capturing. A rerun updates a frame in place and
   keeps the first `captured_at`, so yesterday's demo frames do not move
   to a new day on their own.

4. Start the server with `SEEN_HOME` pointing at the demo home. The seed
   script prints the exact command for your platform. In PowerShell it
   is:

   ```powershell
   $env:SEEN_HOME = "$env:TEMP\seen-demo-home"
   bun src/cli.ts serve --port 7333
   ```

   The default port from config is 7333. Open
   http://localhost:7333 in the browser.

5. Browser setup for every shot:
   - Viewport 1440px wide, zoom 100%, device pixel ratio 1 if possible.
   - Capture the page viewport only (browser screenshot tool or DevTools
     capture), so each PNG is 1440px wide.
   - Pick one theme (light or dark) and use it for all shots.
   - Wait for loading skeletons to finish before capturing.

## Model setup for the Wiki and Ask shots

Today, Timeline, Search, and the evidence canvas work with no model
configured. A wiki page and a proper Ask answer need a model run; the
seed script creates frames only, it does not create wiki pages.

To configure a model: open Settings, Model tab, choose a preset from
the provider dropdown, paste your own API key, click Save model, then
Test connection. Never type a real key into a screenshot. The key field
stays masked, and the saved-key hint shows only a short preview, but
avoid capturing Settings after saving a key you care about (see shot 7).

After a model is configured and saved, build the wiki from the seeded
frames. The scheduler also runs on a timer, but a manual build is
deterministic for the capture session. In PowerShell, from the repo
root (the token file lives in the demo home):

```powershell
$token = (Get-Content "$env:TEMP\seen-demo-home\api-token" -Raw).Trim()
curl.exe -s -X POST -H "Authorization: Bearer $token" -H "Content-Type: application/json" -d '{"force":true,"hours":48}' http://127.0.0.1:7333/api/wiki/build
```

The `hours: 48` window matters: the default build window covers the
last 24 hours, and the seed data includes yesterday morning frames.
Check the JSON response reports pages greater than 0 before shot 4. If
it reports `skipped: "llm_not_configured"`, the model is not configured
or not saved yet.

## Shots, in presentation order

Save each capture into this directory (`docs/screenshots/`) with the
exact lower-case file name shown.

### 1. `today.png` (Today)

- Go to http://localhost:7333/ (the Today page, route `/`).
- Leave the page at the top. The seeded data has 9 frames captured
  today across Brave, Slack, VS Code, and Terminal.
- Capture the viewport with the greeting, the current app line, and
  the start of the recent activity or timeline visible. Do not open a
  frame drawer for this shot.

### 2. `timeline.png` (Timeline)

- Click Timeline in the sidebar (route `/timeline`, today by default).
- Leave the default today view with the latest hour expanded (it opens
  automatically).
- Capture the summary stats, the hour bars, and the expanded hour list.

### 3. `search.png` (Search result)

- Go to http://localhost:7333/search and type `tile cache` in the
  search box (or open `/search?q=tile%20cache` directly).
- Wait for results. The Harborlight seeded frames mention the tile
  cache fix in the Slack bug thread, the pull request review, the
  cache code file, and the release notes.
- Capture the result list with `tile cache` highlighted in the
  excerpts. Do not open a result for this shot; the drawer is shot 6.

### 4. `wiki.png` (Wiki page, needs a model run)

- Click Wiki in the sidebar (route `/wiki`). Open the Harborlight page
  from the list (search the wiki for `Harborlight` if the list is long;
  the slug is whatever the model build assigned).
- Capture the page header, summary, and facts, ideally with a source
  frame link visible.
- If the Wiki is empty, the wiki build has not produced pages yet. Run
  the model setup and manual build above and try again. Do not fake
  this shot: seeded frames alone do not create wiki pages, and with no
  model configured the build returns `llm_not_configured`.

### 5. `ask.png` (Ask answer with citations)

- Click Ask in the sidebar (route `/ask`).
- Ask exactly:

  ```text
  What did June Park decide about the Harborlight chart legend, and who is fixing the freeze when scrubbing the chart?
  ```

- Wait for streaming to finish. A good answer says the legend moves
  below the chart on phones (June Park) and that Felix Rowe is fixing
  the scrubbing freeze with the tile cache change, citing the seeded
  meeting notes, email, and code review frames.
- Capture the question, the finished answer, and the evidence panel.
  Keep the evidence (tool steps) panel visible if the layout shows it.
- With no model configured, Ask only returns local retrieval results
  and says no model is configured. Configure a model first (above) for
  the intended shot.

### 6. `evidence-canvas.png` (Evidence canvas drawer)

- Open Search and search for `Pull request 284`. Click the result
  titled "Pull request 284 - harborlight-app - Visual Studio Code".
  This today VS Code frame was seeded with 9 control elements,
  including a focused "Review comment box".
- In the captured moment drawer, click the `canvas` tab. You should
  see the reconstructed control boxes and a control count.
- Capture the open drawer with the canvas tab active. Close any
  annotation prompt before capturing. (The yesterday Slack bug thread
  frame also has seeded elements, 7 controls, if you need a fallback.)

Optional redaction check (not a deliverable shot): search for
`redaction fixture`, open the Terminal frame, and confirm the text tab
shows `[REDACTED:aws_key]` with a redacted badge. The fictional example
value must not appear anywhere in the UI.

### 7. `settings.png` (Settings model presets)

- Click Settings in the sidebar foot (route `/settings`). The Model
  tab is the default.
- Open the provider dropdown and select a preset such as OpenCode Go,
  so the base URL and chat and background model fields show that
  preset's values. Capture the dropdown and preset fields.
- Leave the api key field empty and do not click Save model for this
  shot. If a real key was saved earlier in the session, the hint under
  the key field shows a short saved-key preview; capture this shot
  before saving a real key, or use a throwaway key created for this
  session and revoked afterwards.

There is intentionally no `voice.png` in the new set.

## Before you finish the capture session

- Check every PNG: Seen wordmark only (no old brand), no real API keys
  or bearer tokens, fictional demo names only, 1440px wide viewport.
- File names are exactly: `today.png`, `timeline.png`, `search.png`,
  `wiki.png`, `ask.png`, `evidence-canvas.png`, `settings.png`.
- Stop the server with Ctrl+C, then delete the demo home
  (`$env:TEMP\seen-demo-home`) when you no longer need it. It contains
  a demo config and token and must not be committed.

## Embedding the PNGs later

`README.md` currently embeds no screenshots by design. Do not change
that as part of the capture itself. When the PNGs exist and someone
asks for them in the README, embed them from the root README with
paths relative to the repository root, for example:

```markdown
![Seen Today](docs/screenshots/today.png)
![Seen Timeline](docs/screenshots/timeline.png)
![Seen Search](docs/screenshots/search.png)
![Seen Wiki](docs/screenshots/wiki.png)
![Seen Ask](docs/screenshots/ask.png)
![Seen evidence canvas](docs/screenshots/evidence-canvas.png)
![Seen Settings model presets](docs/screenshots/settings.png)
```

Only add an embed line after its PNG actually exists in this directory.
