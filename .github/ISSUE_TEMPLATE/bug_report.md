---
name: Bug report
about: Report a problem with Seen
title: ""
labels: bug
assignees: ""
---

**Seen version**

Seen does not currently provide a `--version` flag. To find the version, run `seen help` (or `bun src/cli.ts help` from a checkout) and copy the version from the first line, or check the `version` field in `package.json` (currently `0.1.0`). If you are running from a checkout, also include the git commit, for example the output of `git rev-parse --short HEAD`.

**OS and desktop**

Windows version (for example Windows 11, with build number if you know it), or Linux distribution and desktop environment.

**Steps to reproduce**

1.
2.
3.

**Expected behavior**

What you expected to happen.

**Actual behavior**

What happened instead.

**`seen doctor` output**

Run `seen doctor` (or `bun src/cli.ts doctor` from a checkout) and paste the output here.

Before you paste it, remove any token values, API keys, passwords, and personal paths you do not want to share. Never paste your API key.

**Model provider and model name**

If the problem involves a model, list the provider and model name only. Never include your API key.

**Additional context**

Screenshots, logs, or anything else that helps explain the problem. Redact secrets from anything you attach.
