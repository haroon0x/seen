/**
 * Local capture surfaces for the Seen eval corpus.
 *
 * Every page is generated here so no private screen ever enters the corpus.
 * Pages are deliberately shaped around the identity system's hard cases:
 * a live clock, a view counter, a self-changing window title, focus moves
 * between controls, a substantive paragraph swap, an appended chat message,
 * a long document, a tiny page, and nested controls.
 *
 * Run standalone: bun src/eval/local-pages-server.ts --port 7788
 */

const MARKER = "SeenEval";

function page(title: string, body: string, script = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${MARKER} ${title}</title>
<style>
  body { font-family: Georgia, serif; margin: 2rem; max-width: 70rem; color: #222; }
  h1 { font-size: 1.5rem; }
  section { border: 1px solid #ccc; padding: 1rem; margin: 1rem 0; }
  .muted { color: #666; }
</style>
</head>
<body>
${body}
${script ? `<script>${script}</script>` : ""}
</body>
</html>`;
}

function timerPage(): string {
  return page(
    "Timer",
    `<h1>Evaluation surface: live timer</h1>
<section><p>This page holds a stable heading and one live timer line.</p>
<p>Clock: <span id="clock">0.0 s</span> elapsed</p>
<p class="muted">The rest of the paragraph is static prose about a release checklist.</p></section>`,
    `const start = Date.now();
setInterval(() => {
  const el = document.getElementById("clock");
  if (el) el.textContent = ((Date.now() - start) / 1000).toFixed(1) + " s";
}, 1000);`,
  );
}

function counterPage(): string {
  return page(
    "Counter",
    `<h1>Evaluation surface: live counter</h1>
<section><p>Stable body text for the counter surface.</p>
<p>Rendered frames: <span id="count">1 views</span></p>
<p class="muted">The counter increments on a timer while everything else holds still.</p></section>`,
    `let n = 1;
setInterval(() => {
  n += 1;
  const el = document.getElementById("count");
  if (el) el.textContent = String(n) + " views";
}, 2000);`,
  );
}

function titlePage(): string {
  return page(
    "Title",
    `<h1>Evaluation surface: changing window title</h1>
<section><p>The body of this page never changes.</p>
<p>Only the document title, and therefore the window title, is updated on a timer.</p></section>`,
    `let n = 1;
setInterval(() => {
  n += 1;
  document.title = "${MARKER} Title " + n;
}, 2000);`,
  );
}

function focusPage(): string {
  return page(
    "Focus",
    `<h1>Evaluation surface: moving focus</h1>
<section>
  <p>Same visible text, focus moves between controls.</p>
  <label for="field-a">Alpha field</label>
  <input id="field-a" type="text" value="alpha value">
  <label for="field-b">Beta field</label>
  <input id="field-b" type="text" value="beta value">
  <button id="button-c" type="button">Gamma action</button>
</section>`,
    `const order = ["field-a", "field-b", "button-c"];
let i = 0;
setInterval(() => {
  i = (i + 1) % order.length;
  const el = document.getElementById(order[i]);
  if (el) el.focus();
}, 2000);
document.getElementById("field-a").focus();`,
  );
}

const ARTICLE_A =
  "The release checklist starts with a full replay of the previous week's captures, then a review of every surface whose window title changed without a matching body change. Anything that survives both checks is promoted to the holdout set and never touched again until the thresholds are frozen.";
const ARTICLE_B =
  "The holdout replay begins with a fresh database, a frozen clock, and the same raw frames in a different order. Any pair that lands in a different partition than it did in the training order is flagged as order dependent, fixed in the policy, and replayed from scratch before the score is trusted.";

function articlePage(): string {
  return page(
    "Article",
    `<h1>Evaluation surface: substantive body change</h1>
<section id="article"><p id="paragraph">${ARTICLE_A}</p></section>
<p class="muted">The paragraph above swaps between two substantive variants.</p>`,
    `const variants = [${JSON.stringify(ARTICLE_A)}, ${JSON.stringify(ARTICLE_B)}];
let i = 0;
setInterval(() => {
  i = (i + 1) % variants.length;
  const el = document.getElementById("paragraph");
  if (el) el.textContent = variants[i];
}, 2000);`,
  );
}

function chatPage(): string {
  return page(
    "Chat",
    `<h1>Evaluation surface: message chat</h1>
<section><p class="muted">Incoming messages append over time.</p>
<ul id="messages"><li>Message 1: kickoff notes posted</li></ul></section>`,
    `let n = 1;
setInterval(() => {
  n += 1;
  const list = document.getElementById("messages");
  if (!list) return;
  const li = document.createElement("li");
  li.textContent = "Message " + n + ": review notes posted for the capture round";
  list.appendChild(li);
}, 2500);`,
  );
}

const LONG_PARAGRAPHS = Array.from({ length: 36 }, (_, i) => {
  const n = i + 1;
  return `<p>Paragraph ${n}. The capture pipeline keeps a raw frame per sighting so a later reviewer can reconstruct exactly what was on screen, which fields were focused, and which parts of the window were chrome rather than content. This paragraph exists to make the accessibility tree long enough that the node cap and the character cap both get exercised, and to give the long page surface a body that cannot be confused with a short transient page.</p>`;
}).join("\n");

function longPage(): string {
  return page("Long", `<h1>Evaluation surface: long page</h1>${LONG_PARAGRAPHS}`);
}

function shortPage(): string {
  return page(
    "Short",
    `<h1>Evaluation surface: short page</h1>
<section><p>Two lines only. Nothing else on this page changes.</p></section>`,
  );
}

function nestedPage(): string {
  const rows = Array.from(
    { length: 4 },
    (_, i) =>
      `<tr><td>Row ${i + 1}</td><td><button type="button">Open row ${i + 1}</button></td></tr>`,
  ).join("");
  return page(
    "Nested",
    `<h1>Evaluation surface: nested controls</h1>
<section>
  <p>Outer section label</p>
  <details open>
    <summary>Outer disclosure</summary>
    <div role="group" aria-label="Inner group">
      <p>Inner group description</p>
      <ul><li>Inner item one<button type="button">Item one action</button></li>
          <li>Inner item two<button type="button">Item two action</button></li></ul>
      <table><tbody>${rows}</tbody></table>
    </div>
  </details>
</section>`,
  );
}

export interface LocalPage {
  path: string;
  title: string;
  html: string;
}

export function localPages(): LocalPage[] {
  return [
    { path: "/timer", title: `${MARKER} Timer`, html: timerPage() },
    { path: "/counter", title: `${MARKER} Counter`, html: counterPage() },
    { path: "/title", title: `${MARKER} Title`, html: titlePage() },
    { path: "/focus", title: `${MARKER} Focus`, html: focusPage() },
    { path: "/article", title: `${MARKER} Article`, html: articlePage() },
    { path: "/chat", title: `${MARKER} Chat`, html: chatPage() },
    { path: "/long", title: `${MARKER} Long`, html: longPage() },
    { path: "/short", title: `${MARKER} Short`, html: shortPage() },
    { path: "/nested", title: `${MARKER} Nested`, html: nestedPage() },
  ];
}

export function startLocalPagesServer(opts: { port?: number } = {}) {
  const pages = localPages();
  const byPath = new Map(pages.map((p) => [p.path, p]));
  const server = Bun.serve({
    hostname: "0.0.0.0",
    port: opts.port ?? 7788,
    fetch(req) {
      const url = new URL(req.url);
      const found = byPath.get(url.pathname);
      if (!found) {
        return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
      }
      return new Response(found.html, {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    port: server.port,
    pages,
    stop: () => server.stop(true),
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const portFlag = args.indexOf("--port");
  const port = portFlag >= 0 ? Number(args[portFlag + 1]) : 7788;
  const server = startLocalPagesServer({ port });
  console.log(`seen eval local pages on ${server.url} (${server.pages.length} surfaces)`);
}
