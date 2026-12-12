/**
 * Blind-round local surfaces for the Phase 3b validation set.
 *
 * Separate from the Phase 1 page set on purpose: new pages, new text, new
 * behaviors. Surface ids, hosts and page titles are deliberately neutral
 * (`Workspace Ledger A` ...) so the labeler packet cannot infer the volatility
 * stratum from names. The stratum mapping lives only in the overseer plan.
 *
 * Behaviors are tuned to the strata required by Phase 3b:
 * title-stamp race, URL-lookalike content, browser-suffix lookalike content,
 * numeric substantive change, timer insertion/removal, counter change,
 * focus-only, article paragraph change, chat append, chat edit, table/form
 * value change, code line change, same-title-different-body, repeated visit
 * identical, long page.
 *
 * Run standalone: bun src/eval/blind-pages-server.ts --port 7799
 */

function page(title: string, body: string, script = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
  body { font-family: "Iowan Old Style", Georgia, serif; margin: 2.25rem; max-width: 72rem; color: #1e1e1e; }
  h1 { font-size: 1.5rem; }
  section { border: 1px solid #c9c9c9; padding: 1rem; margin: 1rem 0; }
  .muted { color: #666; }
  code { font-family: "Cascadia Code", Consolas, monospace; }
  table { border-collapse: collapse; }
  td, th { border: 1px solid #bbb; padding: 0.35rem 0.75rem; }
</style>
</head>
<body>
${body}
${script ? `<script>${script}</script>` : ""}
</body>
</html>`;
}

const ARGUMENT_A =
  "The validation ledger records every adjudicated pair before any score is computed: the surface, both capture stamps, the changed lines and the reviewer's reason. A pair that cannot be judged from the packet is marked uncertain and carried forward rather than discarded, so the uncertainty is visible in the final report instead of quietly shrinking the denominator.";
const ARGUMENT_B =
  "The second reading of the same ledger focuses on the edge cases: a single changed digit inside a price, a suffix that mimics browser chrome, and a reference line that looks like an address. Each one is a deliberate false-merge trap; keeping them separate matters more than merging an easy duplicate, because a wrong merge destroys evidence that no later repair can recover.";

function timerRacePage(): string {
  return page(
    "Workspace Ledger A",
    `<h1>Workspace ledger: rotating release title</h1>
<section><p>The heading of this page never changes.</p>
<p>Only the document title rotates on a timer, which also rotates the window title and the accessibility name of the document.</p></section>`,
    `let rev = 0;
setInterval(() => {
  rev += 1;
  document.title = "Workspace Ledger A \u00b7 rev " + rev;
}, 1000);`,
  );
}

function urlLookalikePage(): string {
  return page(
    "Workspace Ledger B",
    `<h1>Workspace ledger: reference links</h1>
<section><p>The body below is stable except for one reference line.</p>
<p id="reference">Reference: https://example.com/a</p>
<p class="muted">The surrounding sentences never change.</p></section>`,
    `let flip = false;
setInterval(() => {
  flip = !flip;
  const el = document.getElementById("reference");
  if (el) el.textContent = "Reference: https://example.com/" + (flip ? "b" : "a");
}, 1500);`,
  );
}

function browserSuffixLookalikePage(): string {
  return page(
    "Workspace Ledger C",
    `<h1>Workspace ledger: status line</h1>
<section><p>One line happens to look like a browser title suffix.</p>
<p id="status">Status - Brave</p>
<p class="muted">Everything else on the page holds still.</p></section>`,
    `let flip = false;
setInterval(() => {
  flip = !flip;
  const el = document.getElementById("status");
  if (el) el.textContent = flip ? "Status - Chrome" : "Status - Brave";
}, 1500);`,
  );
}

function numericSubstantivePage(): string {
  return page(
    "Workspace Ledger D",
    `<h1>Workspace ledger: budget line</h1>
<section><p>A single number in a substantive sentence changes.</p>
<p id="budget">Budget limit: 1200 USD</p>
<p class="muted">The rest of the paragraph is fixed text.</p></section>`,
    `let high = false;
setInterval(() => {
  high = !high;
  const el = document.getElementById("budget");
  if (el) el.textContent = "Budget limit: " + (high ? "1300" : "1200") + " USD";
}, 1500);`,
  );
}

function timerFlapPage(): string {
  return page(
    "Workspace Ledger E",
    `<h1>Workspace ledger: elapsed indicator</h1>
<section><p>The elapsed line appears, disappears and changes value.</p>
<p id="elapsed-host">Elapsed: <span id="elapsed">4 s</span></p>
<p class="muted">The surrounding prose is static so only the indicator moves.</p></section>`,
    `let mode = 0;
setInterval(() => {
  mode = (mode + 1) % 3;
  const host = document.getElementById("elapsed-host");
  if (!host) return;
  host.textContent = mode === 0 ? "Elapsed: 4 s" : mode === 1 ? "Elapsed: 9 s" : "";
}, 1000);`,
  );
}

function counterPage(): string {
  return page(
    "Workspace Ledger F",
    `<h1>Workspace ledger: frame counter</h1>
<section><p>Stable prose for the counter surface.</p>
<p>Frames drawn: <span id="count">1 views</span></p>
<p class="muted">Only the counter value moves.</p></section>`,
    `let n = 1;
setInterval(() => {
  n += 1;
  const el = document.getElementById("count");
  if (el) el.textContent = n + " views";
}, 1000);`,
  );
}

function focusPage(): string {
  return page(
    "Workspace Ledger G",
    `<h1>Workspace ledger: keyboard focus</h1>
<section>
  <p>Visible text is fixed; keyboard focus rotates between three controls.</p>
  <label for="field-one">First review field</label>
  <input id="field-one" type="text" value="first value">
  <label for="field-two">Second review field</label>
  <input id="field-two" type="text" value="second value">
  <button id="action-three" type="button">Third review action</button>
</section>`,
    `const order = ["field-one", "field-two", "action-three"];
let i = 0;
setInterval(() => {
  i = (i + 1) % order.length;
  const el = document.getElementById(order[i]);
  if (el) el.focus();
}, 1000);
document.getElementById("field-one").focus();`,
  );
}

function articlePage(): string {
  return page(
    "Workspace Ledger H",
    `<h1>Workspace ledger: argument paragraph</h1>
<section id="article"><p id="argument">${ARGUMENT_A}</p></section>
<p class="muted">The paragraph above swaps between two substantive readings.</p>`,
    `const variants = [${JSON.stringify(ARGUMENT_A)}, ${JSON.stringify(ARGUMENT_B)}];
let i = 0;
setInterval(() => {
  i = (i + 1) % variants.length;
  const el = document.getElementById("argument");
  if (el) el.textContent = variants[i];
}, 2000);`,
  );
}

function chatAppendPage(): string {
  return page(
    "Workspace Ledger I",
    `<h1>Workspace ledger: appended notes</h1>
<section><p class="muted">Notes append over time.</p>
<ul id="notes"><li>Note 1: intake logged</li></ul></section>`,
    `let n = 1;
setInterval(() => {
  n += 1;
  const list = document.getElementById("notes");
  if (!list) return;
  const li = document.createElement("li");
  li.textContent = "Note " + n + ": reviewer logged a new comment";
  list.appendChild(li);
}, 2000);`,
  );
}

function chatEditPage(): string {
  return page(
    "Workspace Ledger J",
    `<h1>Workspace ledger: edited note</h1>
<section><p class="muted">The note count is fixed; one note is edited in place.</p>
<ul id="notes">
  <li>Note 1: intake logged</li>
  <li id="edited">Note 2: draft ready</li>
</ul></section>`,
    `let flip = false;
setInterval(() => {
  flip = !flip;
  const el = document.getElementById("edited");
  if (el) el.textContent = "Note 2: " + (flip ? "draft reviewed" : "draft ready");
}, 2000);`,
  );
}

function tableFormPage(): string {
  return page(
    "Workspace Ledger K",
    `<h1>Workspace ledger: table and form values</h1>
<section>
  <table>
    <thead><tr><th>Item</th><th>Quality</th></tr></thead>
    <tbody><tr><td>Sample one</td><td id="quality">Quality 80</td></tr></tbody>
  </table>
  <p id="owner">Owner: Alice</p>
</section>`,
    `let step = 0;
setInterval(() => {
  step = (step + 1) % 2;
  const quality = document.getElementById("quality");
  const owner = document.getElementById("owner");
  if (quality) quality.textContent = step ? "Quality 95" : "Quality 80";
  if (owner) owner.textContent = step ? "Owner: Bob" : "Owner: Alice";
}, 1500);`,
  );
}

function codeLinePage(): string {
  return page(
    "Workspace Ledger L",
    `<h1>Workspace ledger: code snippet</h1>
<section><p>The snippet below has one changed line.</p>
<pre><code id="snippet">const retryDelay = 8000;
await flushQueue();</code></pre></section>`,
    `let high = false;
setInterval(() => {
  high = !high;
  const el = document.getElementById("snippet");
  if (el) el.textContent = "const retryDelay = " + (high ? "9000" : "8000") + ";\\nawait flushQueue();";
}, 1500);`,
  );
}

function sameTitleDifferentBodyPage(): string {
  return page(
    "Workspace Ledger M",
    `<h1>Workspace ledger: same title, changing body</h1>
<section><p id="body">${ARGUMENT_B}</p></section>
<p class="muted">The title never changes; the paragraph does.</p>`,
    `const variants = [${JSON.stringify(ARGUMENT_B)}, ${JSON.stringify(ARGUMENT_A)}];
let i = 0;
setInterval(() => {
  i = (i + 1) % variants.length;
  const el = document.getElementById("body");
  if (el) el.textContent = variants[i];
}, 2000);`,
  );
}

function repeatedVisitPage(): string {
  return page(
    "Workspace Ledger N",
    `<h1>Workspace ledger: static handout</h1>
<section><p>This handout is static.</p>
<p class="muted">It is opened twice in the same evaluation round.</p></section>`,
  );
}

const LONG_PARAGRAPHS = Array.from({ length: 30 }, (_, index) => {
  const n = index + 1;
  return `<p>Entry ${n}. The blind ledger is written so that a later reviewer can reconstruct the capture round from the packet alone: which surface was open, when the frame was taken, which lines changed and whether the change is chrome or content. This entry exists to make the accessibility tree long enough to exercise the node and character caps, and to keep the long-page surface clearly distinct from the short changing surfaces in the same round.</p>`;
}).join("\n");

function longPage(): string {
  return page("Workspace Ledger O", `<h1>Workspace ledger: long reference</h1>${LONG_PARAGRAPHS}`);
}

export interface BlindPage {
  path: string;
  title: string;
  html: string;
}

export function blindPages(): BlindPage[] {
  return [
    { path: "/ledger-a", title: "Workspace Ledger A", html: timerRacePage() },
    { path: "/ledger-b", title: "Workspace Ledger B", html: urlLookalikePage() },
    { path: "/ledger-c", title: "Workspace Ledger C", html: browserSuffixLookalikePage() },
    { path: "/ledger-d", title: "Workspace Ledger D", html: numericSubstantivePage() },
    { path: "/ledger-e", title: "Workspace Ledger E", html: timerFlapPage() },
    { path: "/ledger-f", title: "Workspace Ledger F", html: counterPage() },
    { path: "/ledger-g", title: "Workspace Ledger G", html: focusPage() },
    { path: "/ledger-h", title: "Workspace Ledger H", html: articlePage() },
    { path: "/ledger-i", title: "Workspace Ledger I", html: chatAppendPage() },
    { path: "/ledger-j", title: "Workspace Ledger J", html: chatEditPage() },
    { path: "/ledger-k", title: "Workspace Ledger K", html: tableFormPage() },
    { path: "/ledger-l", title: "Workspace Ledger L", html: codeLinePage() },
    { path: "/ledger-m", title: "Workspace Ledger M", html: sameTitleDifferentBodyPage() },
    { path: "/ledger-n", title: "Workspace Ledger N", html: repeatedVisitPage() },
    { path: "/ledger-o", title: "Workspace Ledger O", html: longPage() },
  ];
}

export function startBlindPagesServer(opts: { port?: number } = {}) {
  const pages = blindPages();
  const byPath = new Map(pages.map((entry) => [entry.path, entry]));
  const server = Bun.serve({
    hostname: "0.0.0.0",
    port: opts.port ?? 7799,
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
  const port = server.port ?? opts.port ?? 7799;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    pages,
    stop: () => {
      void server.stop(true);
    },
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const portFlag = args.indexOf("--port");
  const port = portFlag >= 0 ? Number(args[portFlag + 1]) : 7799;
  const server = startBlindPagesServer({ port });
  console.log(`blind eval pages on ${server.url} (${server.pages.length} surfaces)`);
}
