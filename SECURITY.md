# Security policy

## Supported version

Seen is pre-1.0. Only the latest `main` branch is supported. Fixes land
on `main` and are not backported to older commits, because there are no
supported releases yet.

## What Seen stores, and why it matters

Seen captures the text of the window in the foreground and stores it
locally so it can be searched and summarised later. That means:

- Captured screen text is stored in a plaintext SQLite database in the
  Seen home directory (`~/.seen/seen.db` by default). Anyone or any
  program with access to that file on your machine can read it. Use
  full-disk encryption and normal account hygiene if the machine is
  shared.
- The daemon binds to loopback only (`127.0.0.1`) and requires a bearer
  token for its API. The token lives in the same home directory.
- Known secret patterns are redacted before text is stored. Redaction
  is a safety net, not a guarantee: a pattern the redactor does not
  recognise will be stored as captured text. Treat the database as
  sensitive even though redaction ran.

The config file in the home directory can also hold a model API key.
Keep the whole home directory private.

## Reporting a vulnerability

Use GitHub private vulnerability reporting on this repository: go to
the Security tab and choose "Report a vulnerability". Send the details
there, not in a public issue, and do not include exploit code in any
public place.

Please include the affected commit, what the impact is, and enough
detail to reproduce the problem. Never attach your token, your config
file, your database, or captured screen text to a report.

There is no bug bounty and no guaranteed response time. Reports that
show a real boundary being crossed (for example, a non-loopback caller
reaching the API, or captured text being treated as instructions) are
the ones we most want to hear about.
