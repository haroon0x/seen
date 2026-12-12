<p align="center">
  <img src="assets/branding/hero-banner.png" alt="See, the Seen mascot" width="880">
</p>

<h1 align="center">Seen</h1>

<p align="center">Your screen, remembered. Locally.</p>

**Seen is a screen memory for your desktop.** It saves window text locally,
with no screenshots, and you bring your own model key if you want written
answers.

Seen is open source and inspired by Goldfish, written from scratch.

<p align="center">
  <a href="https://github.com/haroon0x/seen/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/haroon0x/seen/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache--2.0-d3462b.svg?labelColor=17130f"></a>
  <a href="https://github.com/haroon0x/seen/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/haroon0x/seen"></a>
</p>

## Install

### Windows

In PowerShell:

```powershell
irm https://raw.githubusercontent.com/haroon0x/seen/main/scripts/install.ps1 | iex
```

Or download the zip from the [Releases page](https://github.com/haroon0x/seen/releases).

Capture works on Windows today. Start the daemon first so the token file
exists, then follow the capture agent setup in
[agent/windows/README.md](agent/windows/README.md).

The build is not signed, so Windows SmartScreen may warn the first time
you run it.

### Linux

```bash
curl -fsSL https://raw.githubusercontent.com/haroon0x/seen/main/scripts/install.sh | bash
```

Linux today is daemon and web UI only. A Linux capture agent is not built
yet, and a spike lives in `tools/linux-spike`. Other tools can still post
text frames to the daemon at `POST /api/ingest`.

<details>
<summary>From source</summary>

You need [Bun](https://bun.sh) 1.3.14, the version CI uses. Then run:

```bash
bun install
bun run build
bun run start
```

Open http://localhost:7333 when it starts. Run `bun link` once if you want
the `seen` command on your PATH, or use `bun src/cli.ts` in place of
`seen`. First start creates `~/.seen/` with the database, the config, and
the API token.

</details>

## What it does

- **Capture:** It saves the text from the foreground window as it changes,
  with no screenshots. It reads the app, the window title, and the readable
  text in the window. Frames are stored in a local SQLite file at
  `~/.seen/seen.db`.
- **Remember:** It builds a timeline and a wiki of the people and projects
  it notices, with rows that cite the frame ids behind them.
- **Ask:** You can ask questions and get answers that point back to the
  frames behind them, so you can open those frames and check the text
  yourself. Search and local recall also run without a model.
- **Agents:** Coding agents can read the same memory over MCP (Model
  Context Protocol). The MCP tools are read-only.

<p align="center">
  <img src="assets/branding/demo-terminal.svg" alt="Seen terminal demo: seeding demo frames, then status, search, ask, and doctor output" width="760">
</p>

Real terminal output from seeded fictional data. Full recording:
[demo/demo.cast](demo/demo.cast).

## Privacy

- Everything sits in a plaintext SQLite file in `~/.seen`, so use full
  disk encryption on a shared machine. The API binds to 127.0.0.1 only
  and needs the token from `~/.seen/api-token`.
- Password fields are skipped, and a focused password field skips the
  whole frame. Password controls and their subtrees are never collected.
- Secrets are redacted before anything is stored.

## Add a model

- Open Settings, pick a preset (OpenAI-compatible, Anthropic, OpenCode Go,
  or Ollama local), and add your own key. It is saved in
  `~/.seen/config.json`. Remote URLs need `https://`, except loopback ones
  like a local Ollama.
- There are two model slots: a chat model for Ask, and a background model
  for the timeline and wiki.
- Without a model it still works in a reduced form: search and local
  recall run, but Ask returns what it found instead of a written answer.
  Wiki pages and written chronicles wait until you add one.

## Connect an agent

Agents can read your memory over MCP. Run `seen mcp` and point your client
at it. It is read-only, and it does not need the daemon running.

## Limits

- Capture is Windows only today, through UI Automation.
- Linux has no capture agent yet. The spike in `tools/linux-spike` is a
  prototype, not a shipped agent.
- No screenshots are stored. Frames hold text only.
- Running from source needs Bun.

## Community

- [Contributing](CONTRIBUTING.md) covers setup and checks for your change.
- [Security](SECURITY.md) explains how to report a problem. Please do not
  post exploit details in public.
- New to the codebase? Start with
  [good first issues](https://github.com/haroon0x/seen/labels/good%20first%20issue).
- Use [Issues](https://github.com/haroon0x/seen/issues) for bugs and
  questions.

## Development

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
