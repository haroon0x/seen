# Contributing to Seen

Thanks for looking. Seen is a local-first TypeScript app: a Bun daemon, a
React web UI, and a Windows capture agent written in PowerShell. This note
covers getting set up and checking your work. It is deliberately short.

## Setup

You need Bun (1.3 or newer works). Then, from the repository root:

```bash
bun install
bun run build
bun run dev
```

`bun run dev` starts two things:

- the daemon on <http://127.0.0.1:7333> (the default port from
  `src/config.ts`)
- the Vite web UI on <http://127.0.0.1:5173>, which proxies `/api` calls to
  the daemon

`bun run build` builds the web UI into `web-dist/`. `bun run start` serves
that build from the daemon on port 7333 instead. The first run creates a
home directory (`~/.seen` by default, or `$SEEN_HOME` if you set it) with
the local database, config, and API token. Tests should use a temp home,
for example `SEEN_HOME=$(mktemp -d)`, so they never touch your real one.

## Verify your change

```bash
bun run verify   # typecheck (tsc --noEmit) and then bun test
bun run build
```

Run all of these before opening a pull request. `bun run verify` is the
typecheck plus the test suite. The build checks the web UI bundle.

## Tests

```bash
bun test
```

Tests live in `tests/`. Keep tests with your changes: if you change
behavior, add or update the test that covers it. A fix without a test that
would have caught the bug is hard to review.

## The capture agent

The capture agent is Windows-only. It lives in `agent/windows/` as
PowerShell scripts (`install.ps1`, `capture.ps1`, `lib.ps1`). Run them
from Windows PowerShell, in that directory. See
`agent/windows/README.md` in that folder for install and manual test
commands. The daemon and UI run anywhere Bun runs, including WSL.

## Code style

The codebase is TypeScript with Bun APIs where they fit naturally
(`Bun.serve`, `bun:sqlite`). Beyond that, keep it simple:

- Run `bun run typecheck` and keep it green.
- Keep tests with changes.
- Write plain commit messages that say what changed and why.

Existing contracts in `docs/` describe how the modules fit together.
Read the relevant one before changing an interface.

## Pull request checklist

- [ ] `bun run typecheck` passes
- [ ] `bun test` passes
- [ ] `bun run build` passes
- [ ] Screenshots attached for UI changes
- [ ] No secrets, tokens, API keys, or captured screen text in the change
- [ ] No absolute local paths in docs or code (use `~/...` or a relative
      path instead of a home directory on one machine)

## Reporting bugs

Please run this and include the output in the bug report:

```bash
seen doctor
# or, without installing the CLI:
bun src/cli.ts doctor
```

It prints the config, token, database, web build, model, and capture
agent checks, plus frame and page counts. It does not print the token
value. Before posting, still remove anything you do not want public:
your username appears in the paths, and you should never paste your
token, your `config.json`, or captured screen text into an issue.

Also include your Seen version or commit, your operating system, and the
steps to reproduce, with what you expected and what happened instead.
