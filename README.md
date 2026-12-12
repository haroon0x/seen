<p align="center">
  <img src="assets/branding/logo.svg" alt="Seen logo" width="88">
</p>

<h1 align="center">Seen</h1>

<p align="center">Your screen, remembered. Locally.</p>

<p align="center">
  <img src="assets/branding/mascot.png" alt="See, the Seen mascot" width="96" style="background:#f3eee5;border-radius:24px;padding:6px">
</p>

<p align="center">
  <a href="https://github.com/haroon0x/seen/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/haroon0x/seen/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache--2.0-d3462b.svg?labelColor=17130f"></a>
</p>

Seen is a screen memory that quietly saves the text from your foreground
window, with no screenshots. It all stays in one SQLite file on your
machine, and you bring your own model key if you want written answers.

It's an open source screen memory inspired by Goldfish, written from
scratch.

## Install

### Windows

Download the latest build from the
[Releases page](https://github.com/haroon0x/seen/releases).
Capture works on Windows today. Start the daemon first so the token file
exists, then see [agent/windows/README.md](agent/windows/README.md) for
the capture agent setup.

### Linux

Linux today is daemon and web UI only, capture is Windows only. A Linux
capture agent is not built yet (a spike lives in
`tools/linux-spike`), so run from source for now. Other tools can still
post text frames to the daemon at `POST /api/ingest`.

### From source

You need [Bun](https://bun.sh) 1.3.14, the version CI uses. Then run:

```bash
bun install
bun run build
bun run start
```

Open http://localhost:7333 when it starts. If you want the `seen` command
on your PATH, run `bun link` once. Otherwise use `bun src/cli.ts` in place
of `seen`. First start creates `~/.seen/` with the database, the config,
and the API token.

## What it does

- It captures window text as it changes, with no screenshots. It reads
  the app, the window title, and the readable text in the window.
- Frames are stored in a local SQLite file at `~/.seen/seen.db`.
- It builds a timeline and a wiki of the people and projects it notices,
  with rows that cite the frame ids behind them.
- You can ask questions and get answers that point back to the frames
  behind them. You can open those frames and check the text yourself.
- Coding agents can read the same memory over MCP (Model Context Protocol).

Once it's capturing, the terminal commands are short:

```bash
seen search screen
seen ask what was I working on
seen doctor
```

## Privacy

- Everything sits in a plaintext SQLite file in `~/.seen`, so use full
  disk encryption on a shared machine. The API binds to 127.0.0.1 only
  and needs the token from `~/.seen/api-token`.
- Password fields are skipped, and a focused password field skips the
  whole frame. Password controls and their subtrees are never collected.
- Secrets are redacted before anything is stored.

## Add a model

- Open Settings, pick a preset (OpenAI-compatible, Anthropic, or OpenCode
  Go), and add your own key. It's saved in `~/.seen/config.json`. Remote
  URLs need `https://`, except loopback ones like a local Ollama.
- There are two model slots: a chat model for Ask, and a background model
  for the timeline and wiki.
- Without a model it still works in a reduced form: search and local
  recall run, but Ask returns what it found instead of a written answer.
  Wiki pages and written chronicles wait until you add one.

## Connect an agent

Agents can read your memory over MCP. Run `seen mcp` and point your
client at it. It's read-only, and it doesn't need the daemon running.

## Limits

- Capture is Windows only today, through UI Automation.
- Linux has no capture agent yet. The spike in `tools/linux-spike` is a
  prototype, not a shipped agent.
- No screenshots are stored. Frames hold text only.
- Running from source needs Bun.

## Development

From a clean checkout:

```bash
bun install
bun run build
bun test
bun run typecheck
```

The web UI lives in `web/`, the tests live in `tests/`, and the module
contracts are in [docs/CONTRACTS.md](docs/CONTRACTS.md).

## License

Released under the [Apache License 2.0](LICENSE).
