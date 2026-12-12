/**
 * Seed a fresh Seen home with fictional demo frames for screenshots.
 *
 * Usage:
 *   bun scripts/seed-demo.ts --home ./demo-home
 *
 * SEEN_HOME is set in main() before any app module is imported (the app
 * modules load through dynamic imports below), then the database is opened
 * and populated through the app's own ingest path (ingestFrame). No frame
 * SQL is written by hand here.
 *
 * All people, organizations, project names, and URLs below are fictional.
 * The one credential-shaped string is the AWS documentation example value
 * (also used in tests/memory-redact.test.ts). The
 * ingest path redacts it before storage, so the stored frame shows a
 * redaction marker instead of the example value.
 *
 * Reruns are safe: ingestFrame hashes the surface plus the redacted,
 * stripped content and updates the existing row (sighting_count and
 * last_seen_at) when the hash matches, instead of inserting a duplicate.
 * The first insert keeps its captured_at, so delete the demo home and seed
 * again if you need the demo dates moved to a new day.
 */

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

type IngestFrameFn = Awaited<typeof import("../src/memory/ingest")>["ingestFrame"];
type CaptureFrameInput = Parameters<IngestFrameFn>[2];
type CaptureElementInput = NonNullable<CaptureFrameInput["elements"]>[number];

interface SeedItem {
  label: string;
  at: number;
  frame: CaptureFrameInput;
}

function usage(): string {
  return [
    "Usage: bun scripts/seed-demo.ts [--home <dir>]",
    "",
    "Seeds fictional demo frames into a Seen home through the app ingest path.",
    "Default home: ./demo-home (relative to the current working directory).",
  ].join("\n");
}

function parseHomeArg(argv: string[]): string {
  let home = resolve(process.cwd(), "demo-home");
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--help" || token === "-h") {
      console.log(usage());
      process.exit(0);
    }
    if (token === "--home") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error("--home needs a directory value");
      home = resolve(process.cwd(), value);
      i += 1;
      continue;
    }
    if (token.startsWith("--home=")) {
      const value = token.slice("--home=".length);
      if (!value) throw new Error("--home needs a directory value");
      home = resolve(process.cwd(), value);
      continue;
    }
    throw new Error(`Unknown argument: ${token}\n${usage()}`);
  }
  return home;
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:\\-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

function startOfLocalDay(ts: number): number {
  const day = new Date(ts * 1000);
  day.setHours(0, 0, 0, 0);
  return Math.floor(day.getTime() / 1000);
}

function atLocal(dayStart: number, hour: number, minute: number): number {
  const when = new Date(dayStart * 1000);
  when.setHours(hour, minute, 0, 0);
  return Math.floor(when.getTime() / 1000);
}

/**
 * Map the intended today times onto times that have already happened.
 *
 * Seeding at 08:00 with a frame stamped today at 16:45 would store a future
 * last_seen_at. When the intended last time is still in the future, the
 * intended span is compressed into the part of today that has elapsed, so
 * every timestamp stays today and stays in the past.
 */
function spreadToday(intended: number[], nowSec: number, todayStart: number): number[] {
  const first = intended[0]!;
  const last = intended[intended.length - 1]!;
  if (last <= nowSec - 60) return intended;
  const end = Math.max(todayStart + 60, nowSec - 60);
  const start = Math.max(todayStart + 60, Math.min(first, end - 3600));
  const span = last - first;
  const mapped = intended.map((ts) =>
    end <= start ? ts : Math.round(start + ((ts - first) / span) * (end - start)),
  );
  for (let i = 1; i < mapped.length; i++) {
    if (mapped[i]! <= mapped[i - 1]!) mapped[i] = mapped[i - 1]! + 1;
  }
  return mapped;
}

function el(
  index: number,
  role: string,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  extra: Partial<CaptureElementInput> = {},
): CaptureElementInput {
  return { index, role, name, value: "", x, y, width, height, depth: 0, ...extra };
}

function text(...rows: string[]): string {
  return rows.join("\n");
}

/**
 * Fourteen fictional frames: five yesterday, nine today, across Brave,
 * Slack, VS Code, and Terminal. Two frames carry control geometry (element
 * bounds) for the evidence canvas shot, and both of those have a focused
 * element.
 */
function buildFrames(nowSec: number): SeedItem[] {
  const todayStart = startOfLocalDay(nowSec);
  const yesterdayStart = todayStart - 86400;

  const todayIntended = [
    atLocal(todayStart, 9, 5),
    atLocal(todayStart, 9, 48),
    atLocal(todayStart, 10, 15),
    atLocal(todayStart, 11, 2),
    atLocal(todayStart, 13, 20),
    atLocal(todayStart, 14, 5),
    atLocal(todayStart, 15, 30),
    atLocal(todayStart, 16, 10),
    atLocal(todayStart, 16, 45),
  ];
  const today = spreadToday(todayIntended, nowSec, todayStart);
  const at = (index: number): number => today[index]!;

  const items: SeedItem[] = [
    {
      label: "yesterday Brave email thread: beta checklist",
      at: atLocal(yesterdayStart, 9, 12),
      frame: {
        app: "Brave",
        windowTitle: "Harborlight launch checklist - Brave",
        url: "https://example.com/harborlight/launch-checklist",
        domain: "example.com",
        content: text(
          "From: Ruth Calder, North Pier Studio",
          "Subject: Harborlight beta checklist and owners",
          "Ruth: the beta freeze moves to Thursday, with the public beta the week after.",
          "June Park owns the final chart legend spacing and the onboarding illustrations.",
          "Felix Rowe owns the tile cache fix and the offline tide table check.",
          "Client note: North Pier Studio approved the mockups on the condition that",
          "the legend stays under the chart on phones.",
          "Open item: confirm the high contrast palette passes on small Android screens.",
          "Please reply on this thread with an owner for the store screenshots.",
        ),
      },
    },
    {
      label: "yesterday Slack bug thread: chart freeze (with elements)",
      at: atLocal(yesterdayStart, 10, 5),
      frame: {
        app: "Slack",
        windowTitle: "#harborlight-bugs - Slack",
        content: text(
          "#harborlight-bugs",
          "June Park: scrubbing the tide chart quickly across a weekend freezes the phone",
          "for a few seconds. It happens most often after switching from day view to week view.",
          "Felix Rowe: I can reproduce it in the simulator with the weekend data set.",
          "Felix Rowe: my current suspect is the chart repainting every tile while",
          "the finger is still moving across the chart.",
          "Ruth Calder: please keep the fix separate from the legend layout change.",
          "June Park: agreed, screenshots for the bug report are in the shared folder.",
        ),
        focused: {
          name: "Message #harborlight-bugs",
          role: "Edit",
          path: ["Slack", "#harborlight-bugs", "Message input"],
        },
        elements: [
          el(0, "Window", "#harborlight-bugs", 0, 0, 1280, 800, { depth: 0 }),
          el(1, "Pane", "Channel header", 0, 0, 1280, 56, { depth: 1 }),
          el(2, "List", "Messages", 280, 56, 1000, 560, { depth: 1 }),
          el(3, "ListItem", "June Park: chart freezes when scrubbing", 300, 96, 960, 64, {
            depth: 2,
            value: "scrubbing the tide chart quickly across a weekend freezes the phone",
          }),
          el(4, "ListItem", "Felix Rowe: investigating the tile repaint", 300, 176, 960, 64, {
            depth: 2,
            value: "the chart repainting every tile while the finger is still moving",
          }),
          el(5, "Edit", "Message #harborlight-bugs", 280, 640, 820, 88, {
            depth: 2,
            focused: true,
            value: "Felix: keeping the fix separate from the legend layout change",
          }),
          el(6, "Button", "Send message", 1116, 656, 140, 48, { depth: 2 }),
        ],
      },
    },
    {
      label: "yesterday VS Code: TideChart legend prototype",
      at: atLocal(yesterdayStart, 11, 30),
      frame: {
        app: "VS Code",
        windowTitle: "TideChart.tsx - harborlight-app - Visual Studio Code",
        content: text(
          "TideChart.tsx",
          "// June Park prototype note: legend sits below the chart on narrow screens.",
          "const legendPlacement = width < 600 ? 'below' : 'overlay';",
          "Felix Rowe comment: keep the overlay branch for tablets, the data set is dense there.",
          "June Park comment: the below placement needs the tide height labels at full size.",
          "TODO Harborlight: remove the temporary outline around the chart card.",
          "Test case to add: rotate the device while the weekend range is on screen.",
        ),
      },
    },
    {
      label: "yesterday Terminal: failing repaint test",
      at: atLocal(yesterdayStart, 14, 0),
      frame: {
        app: "Terminal",
        windowTitle: "Terminal - harborlight-app",
        content: text(
          "$ bun test src/chart/repaint.test.ts",
          "FAIL src/chart/repaint.test.ts",
          "expected the tile cache to reuse bounds, received a full repaint for every frame",
          "Felix Rowe note: the failing test matches the freeze June Park saw in Slack.",
          "$ bun test src/chart/repaint.test.ts --watch",
          "watching for changes, fix not applied yet",
        ),
        focused: {
          name: "Terminal input",
          role: "Edit",
          path: ["Terminal", "harborlight-app", "Terminal input"],
        },
      },
    },
    {
      label: "yesterday Brave project notes: early decisions",
      at: atLocal(yesterdayStart, 16, 20),
      frame: {
        app: "Brave",
        windowTitle: "Harborlight project notes - Brave",
        url: "https://example.com/harborlight/project-notes",
        domain: "example.com",
        content: text(
          "Harborlight project notes",
          "Decision: the tide chart legend moves below the chart on phones.",
          "Decision: the offline tide table stays in the beta, even though it needs a smaller font.",
          "June Park is checking the high contrast palette on a small Android phone.",
          "Felix Rowe is splitting the cache fix from the legend layout work.",
          "Ruth Calder moved the beta freeze to Thursday to leave room for the fix.",
          "Open question: do store screenshots show day view or week view first?",
        ),
      },
    },
    {
      label: "today Slack standup: freeze date and owners",
      at: at(0),
      frame: {
        app: "Slack",
        windowTitle: "#harborlight-standup - Slack",
        content: text(
          "#harborlight-standup",
          "Ruth Calder: Harborlight beta freeze is Thursday, public beta follows next week.",
          "June Park: legend spacing is ready for review, palette check is almost done.",
          "Felix Rowe: the tile cache fix is in review, the freeze test passes locally.",
          "June Park: please keep store screenshots on day view until the fix is verified.",
          "Ruth Calder: North Pier Studio gets the preview build after the freeze.",
        ),
      },
    },
    {
      label: "today VS Code code review: pull request 284 (with elements)",
      at: at(1),
      frame: {
        app: "VS Code",
        windowTitle: "Pull request 284 - harborlight-app - Visual Studio Code",
        content: text(
          "Pull request 284: Harborlight chart tile cache",
          "Felix Rowe opened this change to reuse tile bounds while scrubbing.",
          "June Park commented: the legend labels still crowd the tide height numbers.",
          "June Park suggested: add eight pixels between the legend row and the chart axis.",
          "Felix Rowe replied: the spacing change stays separate so the cache fix is reviewable.",
          "Review state: one approval and one requested change are still open.",
          "Files changed: TideChart.tsx, chart/cache.ts, and repaint.test.ts.",
          "Focused control: the review comment box in the right pane.",
        ),
        focused: {
          name: "Review comment box",
          role: "Edit",
          path: ["Pull request 284", "Review comments", "Review comment box"],
        },
        elements: [
          el(0, "Window", "TideChartLegend.tsx - harborlight-app", 0, 0, 1440, 900, { depth: 0 }),
          el(1, "Pane", "Activity bar", 0, 0, 56, 900, { depth: 1 }),
          el(2, "Pane", "Explorer, harborlight-app files", 56, 0, 280, 900, { depth: 1 }),
          el(3, "TreeItem", "TideChartLegend.tsx", 76, 120, 240, 32, { depth: 2 }),
          el(4, "Document", "Editor, TideChartLegend.tsx", 356, 64, 700, 640, { depth: 1 }),
          el(5, "Pane", "Review comments", 1076, 64, 344, 640, { depth: 1 }),
          el(6, "Edit", "Review comment box", 1096, 560, 304, 96, {
            depth: 2,
            focused: true,
            value: "Legend labels need more breathing room on small screens",
          }),
          el(7, "Button", "Add review comment", 1096, 672, 180, 40, { depth: 2 }),
          el(8, "Button", "Approve changes", 1292, 672, 128, 40, { depth: 2 }),
        ],
      },
    },
    {
      label: "today Brave email thread: palette approval follow-up",
      at: at(2),
      frame: {
        app: "Brave",
        windowTitle: "Re: Harborlight palette approval - Brave",
        url: "https://example.com/harborlight/palette-approval",
        domain: "example.com",
        content: text(
          "From: Mina Okafor, North Pier Studio",
          "Subject: Harborlight palette approval",
          "Mina: North Pier Studio approves the high contrast palette for the beta.",
          "Mina: June Park, thank you for checking the small screen version again.",
          "The legend must stay below the chart on phones, exactly as mocked up.",
          "Felix Rowe: the preview build will include the tile cache fix.",
          "Ruth Calder: I will send the store screenshot list after the freeze.",
        ),
      },
    },
    {
      label: "today VS Code: tile cache fix in chart/cache.ts",
      at: at(3),
      frame: {
        app: "VS Code",
        windowTitle: "chart/cache.ts - harborlight-app - Visual Studio Code",
        content: text(
          "chart/cache.ts",
          "export function reuseTileBounds(bounds: TileBounds, next: TileBounds) {",
          "Felix Rowe note: bounds are reused while the pointer is scrubbing.",
          "June Park comment: keep the cache keyed by zoom level, not by screen width.",
          "Ruth Calder asked for a comment explaining the weekend data case.",
          "Change note: the repaint test now covers day view and week view.",
          "}",
        ),
      },
    },
    {
      label: "today Terminal: chart tests pass",
      at: at(4),
      frame: {
        app: "Terminal",
        windowTitle: "Terminal - harborlight-app",
        content: text(
          "$ bun test src/chart/repaint.test.ts src/chart/legend.test.ts",
          "18 pass, 0 fail, 42 expect calls across 2 files",
          "Felix Rowe note: the legend test passes after the June Park spacing change.",
          "$ bun run lint",
          "lint clean for the chart folder",
          "Next: manual scrubbing check on the weekend data set.",
        ),
      },
    },
    {
      label: "today Slack: cache fix landed, QA assigned",
      at: at(5),
      frame: {
        app: "Slack",
        windowTitle: "#harborlight-standup - Slack",
        content: text(
          "#harborlight-standup",
          "Ruth Calder: the Harborlight beta freeze stays on Thursday.",
          "Felix Rowe: the tile cache fix landed, please retest the weekend scrub freeze.",
          "June Park: the legend spacing looks right on the small phone now.",
          "Ruth Calder: the QA pass owns the offline tide table check before the freeze.",
          "June Park: store screenshots will use day view first.",
        ),
      },
    },
    {
      label: "today VS Code: beta release notes draft",
      at: at(6),
      frame: {
        app: "VS Code",
        windowTitle: "release-notes.md - harborlight-app - Visual Studio Code",
        content: text(
          "release-notes.md",
          "Harborlight beta notes, draft",
          "New: the tide chart legend sits below the chart on phones.",
          "Fixed: scrubbing across a weekend no longer freezes the chart.",
          "Fixed: cached tile bounds are reused while the finger moves.",
          "Known issue: store screenshots still show the old palette on one screen.",
          "June Park to confirm the known issue wording before Ruth sends the preview.",
          "Felix Rowe to add the offline tide table note after the QA pass.",
        ),
      },
    },
    {
      label: "today Brave meeting notes: design review recap",
      at: at(7),
      frame: {
        app: "Brave",
        windowTitle: "Harborlight design review recap - Brave",
        url: "https://example.com/harborlight/design-review-recap",
        domain: "example.com",
        content: text(
          "Harborlight design review recap",
          "Present: June Park, Felix Rowe, Ruth Calder, and Mina Okafor from North Pier Studio.",
          "Decision: the chart legend moves below the chart on phones.",
          "Decision: the offline tide table stays in the beta build.",
          "Decision: the high contrast palette is approved for the beta.",
          "Decision: the beta freeze is Thursday, separate from the legend spacing change.",
          "Follow up: Felix Rowe verifies the scrubbing freeze fix on the weekend data set.",
          "Follow up: June Park sends final store screenshots in day view first.",
        ),
      },
    },
    {
      label: "today Terminal: redaction fixture check (fabricated key)",
      at: at(8),
      frame: {
        app: "Terminal",
        windowTitle: "Terminal - redaction check - harborlight-app",
        content: text(
          "$ cat docs/examples/redaction-fixture.txt",
          "The fixture below is fabricated for this demo and uses the AWS documentation example value.",
          "export AWS_ACCESS_KEY_ID=" + "AKIA" + "IOSFODNN7EXAMPLE",
          "Felix Rowe note: remove the pasted snippet from the terminal scrollback.",
          "$ bun test src/chart",
          "19 pass, 0 fail after the cache and legend changes",
          "June Park note in Slack: screenshots come from day view, not the frozen week view.",
        ),
      },
    },
  ];

  return items;
}

async function main(): Promise<void> {
  const home = parseHomeArg(process.argv.slice(2));

  // Set SEEN_HOME before importing any app module. homeDir() in src/config.ts
  // reads this variable, and loadConfig/openDb both close over it.
  process.env.SEEN_HOME = home;

  const configMod = await import("../src/config");
  const dbMod = await import("../src/db/index");
  const ingestMod = await import("../src/memory/ingest");

  const { loadConfig, dbPath } = configMod;
  const { openDb, closeDb } = dbMod;
  const { ingestFrame } = ingestMod;

  const hadDatabase = existsSync(dbPath());
  if (hadDatabase) {
    console.log(`Existing database found at ${dbPath()}.`);
    console.log(
      "Rerunning is safe: ingestFrame dedupes by a hash of the surface plus the " +
        "redacted content, so matching frames update in place instead of duplicating.",
    );
  }

  const config = loadConfig();
  const port = config.port;
  const items = buildFrames(Math.floor(Date.now() / 1000));

  let inserted = 0;
  let updated = 0;
  let ignored = 0;
  let redactions = 0;
  const ignoredLabels: string[] = [];

  const db = openDb();
  try {
    for (const item of items) {
      const result = ingestFrame(db, config, { ...item.frame, capturedAt: item.at }, {
        now: item.at,
        clientId: "seed-demo",
        platform: process.platform,
      });
      redactions += result.redactions;
      if (result.inserted) {
        inserted += 1;
        console.log(`inserted  ${item.label}  frame=${result.frameId} redactions=${result.redactions}`);
      } else if (result.updated) {
        updated += 1;
        console.log(
          `updated   ${item.label}  frame=${result.frameId} sightings=${result.sightingCount} redactions=${result.redactions}`,
        );
      } else {
        ignored += 1;
        ignoredLabels.push(`${item.label} (${result.ignored ?? "ignored"})`);
        console.log(`ignored   ${item.label}  reason=${result.ignored ?? "unknown"}`);
      }
    }
  } finally {
    closeDb(db);
  }

  console.log("");
  console.log(`Seeded fictional demo data into ${home}`);
  console.log(
    `Frames: ${inserted} inserted, ${updated} updated, ${ignored} ignored, ${redactions} redactions ` +
      `(${items.length} demo frames attempted)`,
  );
  console.log(
    "Note: matching frames dedupe by content hash on rerun (updated, not inserted), " +
      "and the first insert keeps its captured_at. Delete the demo home to reseed for a new day.",
  );

  const serveCommand =
    process.platform === "win32"
      ? `$env:SEEN_HOME = "${home}"; bun src/cli.ts serve --port ${port}`
      : `SEEN_HOME=${shellQuote(home)} bun src/cli.ts serve --port ${port}`;
  console.log("");
  console.log("Next steps (run from the repository root):");
  const repoRoot = resolve(import.meta.dir, "..");
  if (!existsSync(join(repoRoot, "web-dist", "index.html"))) {
    console.log("  bun run build");
  }
  console.log(`  ${serveCommand}`);
  console.log(`  Open http://localhost:${port}`);

  if (ignored > 0) {
    console.error(`Warning: ${ignored} frame(s) were ignored: ${ignoredLabels.join("; ")}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
