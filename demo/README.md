# Seen terminal demo

`demo.cast` is a short asciinema recording (version 2, 100 by 32) of a real
terminal session. It was produced by running the commands below under a PTY
with `demo/record-demo.py`, not by writing output by hand.

## What it shows

1. `bun scripts/seed-demo.ts --home /tmp/seen-demo-<random>`
   Seeds fictional demo frames into a fresh temporary Seen home and prints
   one line per frame plus a summary (14 inserted, 1 redaction in the
   current recording). All seed people, projects, and URLs are fictional.
2. `export SEEN_HOME=/tmp/seen-demo-<random>`
   Points the following commands at that temp home.
3. `bun src/cli.ts status`
   Shows the seeded counts from the local database (14 frames, 9 today).
   The recorder pins the temp home to a free local port first, so status
   reads the demo database instead of any unrelated daemon on port 7333.
4. `bun src/cli.ts search Harborlight | head -n 12`
   Shows real search hits with excerpts and frame ids.
5. `timeout 20 bun src/cli.ts ask "What was the Slack chart bug?"`
   No model is configured in the temp home, so Seen prints its local
   fallback honestly: it says this is retrieval, not an answer, lists the
   matching Slack evidence, and prompts to set a provider. The ask turn is
   then folded into memory as one extra frame, which is why the next step
   reports 15 frames.
6. `bun src/cli.ts doctor | head -n 15`
   Shows config, token path (never the token value), web build, database,
   model, capture agent, and last port checks.

Each run uses a new temp home under `/tmp` and deletes it afterwards. Only
the cast file is kept, so the temp path visible in the recording no longer
exists after recording.

## Play it

Install asciinema, then run from the repository root:

```sh
asciinema play demo/demo.cast
```

## Re-record it

From the repository root:

```sh
python3 demo/record-demo.py
```

This recreates the temp home, runs the same commands with short pauses
between them, checks that the Seen API token does not appear in the cast,
deletes the temp home, and rewrites `demo/demo.cast`.

## Limits

This is a terminal CLI demo only. Capturing the web UI needs a separate
Windows browser session later. The demo data is fictional and comes from
`scripts/seed-demo.ts`; it is seeded on every recording so frame dates
stay current.
