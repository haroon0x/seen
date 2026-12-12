# Seen

Seen is a local-first screen memory for desktop. It captures the foreground
window as accessibility text, with no screenshots, and stores frames in one
local SQLite file. It builds a timeline and an entity wiki from those frames,
answers questions against them, and exposes the same memory to coding agents
over MCP.

Seen is an open source alternative in the style of Goldfish, inspired by its public behavior, built clean-room as a local-first implementation.

## Quick start

Requirements: [Bun](https://bun.sh) 1.3.14, the version CI uses. For capture,
Windows with PowerShell 5.1. The daemon and web UI run on Linux and on Windows.

From a clean checkout:

```bash
bun install
bun run build
bun run start
```

Open http://localhost:7333. The default port is 7333.

The CLI examples in this README use the `seen` command. Put it on PATH once:

```bash
bun link
```

If you do not run `bun link`, replace `seen` with `bun src/cli.ts` in the
examples.

### Files created on first daemon start

Starting the daemon creates `~/.seen/`. The directory is created with mode
0700 when it does not exist.

| Path | Contents |
| --- | --- |
| `~/.seen/seen.db` | SQLite store in WAL mode, with FTS5 indexes |
| `~/.seen/config.json` | Settings. A saved model API key is stored here, mode 0600 |
| `~/.seen/api-token` | Bearer token for the local API, 64 hex characters |
| `~/.seen/effective-port` | Last port the daemon listened on |
| `~/.seen/identity.md` | Short identity note for Ask, created when you save one |

### Capture on Windows

Capture works on Windows today. The agent reads the foreground window through
UI Automation and posts text frames to the daemon. It does not take screenshots.

Start the daemon first, so the token file exists. Then get the token:

```bash
cat ~/.seen/api-token
```

In PowerShell, from the repository root:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\agent\windows\install.ps1 -Token "<paste token>"
```

The endpoint defaults to `http://127.0.0.1:7333` and the interval defaults to
8 seconds. Add `-Start` to start the agent hidden in the same step, or add
`-IntervalSec 8` to set the interval at install time.

The installer copies the agent scripts to `%LOCALAPPDATA%\Seen\agent`, writes
`%LOCALAPPDATA%\Seen\agent.json`, and registers a `Seen Capture` logon task.
When task registration is denied, it falls back to an `HKCU\...\Run` entry
with the same name. See [agent/windows/README.md](agent/windows/README.md) for
the full agent options.

Test one frame without posting it:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\agent\windows\capture.ps1 -Once -DryRun
```

Uninstall:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\agent\windows\install.ps1 -Uninstall
```

### Run on Linux

The daemon and the web UI run on Linux today. Run the three commands in the
quick start and open http://localhost:7333.

There is no Linux capture agent in this tree. A Linux agent is in progress,
as a research spike. It is not shipped code yet.

The ingest endpoint accepts frames from any source that can send JSON. Post
one frame, or `{"frames": [...]}` with at most 50 frames, to
`POST /api/ingest` with the bearer token from `~/.seen/api-token`:

```bash
curl -H "Authorization: Bearer $(cat ~/.seen/api-token)" \
  -H "Content-Type: application/json" \
  -d '{"app":"Firefox","windowTitle":"Example","content":"Text read from the window."}' \
  http://127.0.0.1:7333/api/ingest
```

A frame needs at least `app` and `content`. `windowTitle`, `url`, `domain`,
`capturedAt`, `focused`, and `elements` are optional. The CLI form writes
through the same ingest path without the daemon:

```bash
seen ingest --text "A note to keep." --app Cursor
```

There is no macOS capture agent in this tree.

## How it works

```
Windows UIA agent --POST /api/ingest--> daemon (127.0.0.1, bearer token)
                                            |
frame -> normalize -> pause/blacklist check -> password check
      -> redact -> strip window-title lines -> learn/strip boilerplate
      -> hash -> upsert frame row (+ optional control geometry)
      -> working memory, activity events, time ledger
                                            |
                          +-----------------+-----------------+
                          v                                   v
                 chronicle                         wiki + open loops
          hour, day, week, month, year        person, project, topic, tool, org
          rows cite frame_ids and             pages and facts cite source frame ids
          child_ids                           facts keep created, confirmed, invalid times
                          |                                   |
                          +-----------------+-----------------+
                                            |
                          Ask (web + CLI), FTS search, MCP tools, web UI
```

- Frames are the evidence. Chronicle rows, wiki pages, facts, and open loops
  store the frame ids they were derived from. You can open those frames and
  check the text behind a summary or an answer.
- Re-sighting the same frame updates one row. The hash covers the surface and
  the redacted, stripped content. A repeat sighting updates `last_seen_at`,
  `duration_s`, and `sighting_count` instead of adding a duplicate row.
  Control geometry does not feed the hash.
- The scheduler runs inside the daemon process. It ticks every 60 seconds,
  builds chronicles on the configured cadence (default 5 minutes), and runs
  one wiki build per local day at the configured hour (default 02:00).
- Ask builds an evidence packet first: recent activity, the current day
  chronicle, top search hits, wiki pages, and open loops. With a model, Ask
  can open frames by id during the turn. Captured text reaches the model
  inside fences and is marked as untrusted data.
- `get_snapshots` is the wire name for opening frames by id over MCP. The
  internal concept is a frame.

## Capture and privacy

- Text only. The Windows agent walks the UI Automation tree and sends app,
  window title, URL when present, focused control details, readable text, and
  a compact control map (role, name, value, bounds). The database stores those
  fields. It stores no screenshot images.
- Password fields are skipped. The agent never collects password or secure
  controls or their subtrees, and a focused password field skips the frame.
  The daemon also rejects screen frames whose focused role marks a secure
  input.
- Redaction runs before storage. The ingest path redacts body text, the URL
  field, and control map text before any row is written. The pattern bank
  covers private keys, JWTs, bearer and basic auth values, common vendor keys,
  connection strings, credential URLs, card numbers that pass a Luhn check,
  IBANs that pass a checksum, SSNs, CVV values in context, tokenized URL
  parameters, and secret assignments such as `password = ...`.
- Pause and blacklists exist. Capture can be paused through
  `POST /api/capture/pause` and resumed through `POST /api/capture/resume`.
  Paused frames return `ignored: "paused"` and write no row. App and domain
  blacklists live in `capture.blacklistApps` and `capture.blacklistDomains`
  in config. Seen's own windows are blacklisted by default.
- Clipboard is off by default. The agent includes clipboard text only when
  the `-Clipboard` option or the agent config turns it on.
- The API binds to 127.0.0.1 only. Requests with a non-loopback Host or Origin
  are rejected. Every `/api` route except `/api/health` requires the bearer
  token from `~/.seen/api-token`, which the daemon creates on first run.
- The database is plaintext SQLite. Anyone who can read `~/.seen/seen.db`
  can read the stored frames. Use full disk encryption on a shared machine.
- Captured screen text is stored with trust `untrusted` by default. Text you
  write through the CLI or a chat fold is stored with trust `user` instead.

## Add a model

No model is configured by default. The default provider is `off`.

Without a model, Seen still captures frames, searches them with FTS5, and
writes extractive chronicle summaries. Ask returns local retrieval results
and says that no model is configured. Wiki pages, model-written chronicles,
and extracted commitments need a model.

Open Settings, then Model, to configure one. You supply the API key. A saved
key is stored in `~/.seen/config.json` with mode 0600. The
`SEEN_LLM_API_KEY` environment variable overrides a saved key.

| Preset in Settings | What it does |
| --- | --- |
| OpenCode Go | Uses `https://opencode.ai/inference/go/openai/v1` with the `x-opencode-session` header. The preset sets chat and background models to `deepseek-v4.1-flash` |
| OpenAI-compatible | Posts to the base URL you set. The preset defaults to `https://api.openai.com/v1`. The Ollama preset sets provider `openai`, base URL `http://localhost:11434/v1`, and model `llama3.2` |
| Anthropic | Uses the native Anthropic client against the base URL you set. The preset defaults to `https://api.anthropic.com/v1` |
| Off | Local recall only |

Two model fields are used. The chat model handles Ask conversations and tool
calls. The background model handles chronicles, wiki extraction, and open
loop extraction. A cheaper model is a practical choice for the background
field.

For OpenAI-compatible endpoints, remote base URLs must use `https://`.
Plain `http://` is accepted for loopback endpoints, such as a local Ollama
server. Provider environment variables `OPENCODE_GO_API_KEY` (or
`OPENCODE_API_KEY`), `OPENAI_API_KEY`, and `ANTHROPIC_API_KEY` are also read
when no saved key applies.

### Voice in Ask

Ask can take a spoken question. Click the mic or press Ctrl+Shift+Space,
speak, and click again to stop. The browser holds the recording in memory and
posts it only to the local daemon. The daemon hands the clip to the locally
installed Hex app on Windows, which transcribes it on this machine. The
temporary audio file is deleted after transcription, and the recording is
not retained. No speech API receives it.

This needs Windows. Hex is a Windows app. Seen resolves the Hex CLI from
`SEEN_HEX_CLI`, then from `voice.hexCliPath` in config, then from a standard
install under `/mnt/c/Users/<user>/AppData/Roaming/hex` on WSL setups. If Hex
is not found, voice input reports the error and typing still works. Replies
can be read aloud through browser speech synthesis when that setting is on.

## Connect an agent over MCP

`seen mcp` starts a read-only MCP server on stdio. It speaks newline-delimited
JSON-RPC on stdin and stdout, and logs to stderr only.

The server opens `~/.seen/seen.db` read-only and reads it directly. It does
not need the daemon to be running, and it never creates a database. If the
database is missing, tool calls return an error that says to run
`seen serve` first.

There are 19 tools. None of them write memory, send messages, or change
settings.

- Search and frames: `search_memory`, `get_snapshots`, `get_recent_activity`,
  `get_working_memory`, `read_session`
- Timeline and wiki: `get_chronicle`, `search_wiki`, `get_wiki_page`,
  `list_wiki`, `get_memory_facts`
- Work and time: `get_promises`, `list_followups`, `get_attention_context`,
  `get_nudge_history`, `get_work_context`, `get_time_report`,
  `list_time_rules`
- Status: `get_capture_status`, `get_stats`

Copy a setup snippet from Settings, then the MCP tab. Pick a client and paste
the snippet. Seen does not write another agent's config file. Snippets are
provided for Claude Code, Cursor, Codex, Gemini CLI, and Claude Desktop.

Claude Code:

```bash
claude mcp add seen -- bun "/absolute/path/to/seen/src/cli.ts" mcp
```

Cursor, Gemini CLI, and Claude Desktop use JSON config:

```json
{
  "mcpServers": {
    "seen": {
      "command": "bun",
      "args": ["/absolute/path/to/seen/src/cli.ts", "mcp"]
    }
  }
}
```

Codex uses TOML config:

```toml
[mcp_servers.seen]
command = "bun"
args = ["/absolute/path/to/seen/src/cli.ts", "mcp"]
```

## CLI

| Command | What it does |
| --- | --- |
| `seen serve [--port 7333] [--open] [--no-scheduler]` | Start the daemon and web UI. `seen start` is an alias |
| `seen init` | Create `~/.seen` and print the config, database, and token paths |
| `seen status` | Print daemon health when running, or local counts when it is not |
| `seen search <query> [--limit 20]` | Search captured frames by text |
| `seen ask <question> [--thread <id>]` | Ask a question in the terminal |
| `seen ingest --text <text> --app <app> [--title <title>] [--url <url>]` | Add one note or external frame |
| `seen ingest --json <file>` | Add one frame, or a list of frames, from a JSON file |
| `seen capture [--once] [--interval 8]` | Run the Windows capture agent. Windows only: this command runs `powershell.exe` |
| `seen mcp` | Run the read-only MCP stdio server |
| `seen settings` | Print settings with the API key shown only as a preview |
| `seen settings set <path>=<value> [...]` | Patch settings in `config.json`, one assignment per argument |
| `seen token [--show]` | Print the API token masked, or in full with `--show` |
| `seen export --out <file.jsonl>` | Export all frames as JSONL. Without `--out`, the name is `seen-export-<date>.jsonl` |
| `seen doctor` | Check config, token file, web build, database counts, model state, agent file, and last port |
| `seen open` | Open the web UI in a browser at the current port |
| `seen reset --yes` | Delete the database files and `identity.md`. Config and token are kept |
| `seen refit [--surface <surface>]` | Rebuild learned boilerplate (chrome) profiles |
| `seen dedupe [--dry-run]` | Merge exact duplicate frame rows. `--dry-run` only counts them |
| `seen scorecard [--json]` | Print capture and memory counts: frames, sightings, duplicates, boilerplate, wiki, chronicles, open loops |
| `seen prune-self [--dry-run]` | Delete old frames captured from Seen's own UI |
| `seen help` | Print the built-in command list |

## What it does not do

- No screenshots are stored. Frames hold accessibility text and, when the
  agent sends it, a control map with role, name, value, depth, focus state,
  and bounds.
- Capture is Windows-only today. There is no Linux or macOS capture agent in
  this tree. The ingest endpoint accepts frames from other sources, as shown
  in the Linux section.
- The database is plaintext SQLite. Redaction runs before rows are written,
  and text matching the redaction patterns is removed instead of stored.
  Text that does not match a pattern is stored as read. Use full disk
  encryption when other people can use the machine.
- Default search is lexical. FTS5 over frames does the searching in the CLI,
  the UI, Ask, and MCP. Embeddings exist for wiki pages only, and only when
  an embedding model is configured. The scheduler writes those vectors after
  a wiki build. No frame embeddings are stored, and semantic wiki search is
  not called by the production search paths in this tree.
- Background jobs run in-process. Chronicles, wiki builds, and embedding
  writes run on a timer inside the daemon. Stop the daemon and those jobs
  stop. `--no-scheduler` turns them off while the daemon keeps serving.
- Seen is not a calendar or mailbox client. It only knows what it captured.
  Work-state MCP tools return a coverage block that states the time range
  and frame count behind the result.
- A frame with no readable text is skipped, not stored empty. UI Automation
  coverage varies by app, so some windows produce no usable text.
- Voice input needs the Hex app on Windows. Without Hex, Ask still works by
  typing. There is no cloud speech fallback.

## Development

```bash
bun run dev        # daemon on 7333 (watch mode) plus Vite on 5173
bun run build      # build the web UI into web-dist/
bun test           # run the test suite
bun run typecheck  # TypeScript check, no emit
bun run verify     # typecheck, then tests
```

Layout:

```
src/
  api/        HTTP routes behind the bearer token
  memory/     ingest, redaction, boilerplate, search, time, work state
  derive/     chronicle, wiki, loops, embeddings, scheduler
  llm/        OpenAI-compatible client, Anthropic client, mock client
  chat/       Ask evidence packet, tool loop, local fallback answers
  mcp/        read-only stdio server, tool table, client snippets
  voice/      Hex local transcription boundary
  db/         schema and row mapping
  cli.ts      CLI entry point, including the serve command
  server.ts   daemon HTTP server on 127.0.0.1
web/          React web UI
agent/windows PowerShell UI Automation capture agent and installer
tests/        Bun tests
```

The module contracts are in [docs/CONTRACTS.md](docs/CONTRACTS.md).

## License

Seen is released under the Apache License 2.0.
