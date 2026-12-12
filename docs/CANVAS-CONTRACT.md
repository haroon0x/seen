# Evidence canvas contract

Goal: render a captured frame as a reconstructed UIA control map, highlight
evidence, and let the user draw persisted annotations. No screenshots are
stored or sent.

## Shared DTOs (already in `shared/types.ts`)

- `CaptureElement`: `index`, `role`, `name?`, `value?`, `x`, `y`, `width`,
  `height`, `depth?`, `focused?`, `offscreen?`
- `CaptureFrame.elements?: CaptureElement[]`
- `FrameElement extends CaptureElement` with `frameId`
- `AnnotationKind = "box" | "arrow" | "note"`
- `AnnotationColor = "accent" | "gold" | "sage"`
- `FrameAnnotation`: `annotationId`, `frameId`, `kind`, `x1`, `y1`, `x2`,
  `y2`, `text`, `color`, `createdAt`
- `AnnotateInput`: `kind`, `x1`, `y1`, `x2`, `y2`, `text?`, `color?`
- `FrameDetail`: `frame`, `elements`, `annotations`, `before`, `after`

## Coordinates

Element geometry is absolute screen pixels from UIA. The canvas computes the
union bounds of all elements with positive width and height, adds 2 percent
padding, and uses that as its SVG viewBox.

Annotation coordinates are normalized `0..1` relative to that same union box.
`box` uses the drag start and end as opposite corners. `arrow` uses start as
tail and end as head. `note` uses start as the anchor point; `x2/y2` are the
anchor. Store normalized coordinates, never raw pixels.

## Database

```sql
CREATE TABLE IF NOT EXISTS frame_elements (
  frame_id   TEXT NOT NULL REFERENCES frames(frame_id) ON DELETE CASCADE,
  element_index INTEGER NOT NULL,
  role          TEXT NOT NULL DEFAULT '',
  name          TEXT NOT NULL DEFAULT '',
  value         TEXT NOT NULL DEFAULT '',
  depth         INTEGER NOT NULL DEFAULT 0,
  x             INTEGER NOT NULL,
  y             INTEGER NOT NULL,
  width         INTEGER NOT NULL DEFAULT 0,
  height        INTEGER NOT NULL DEFAULT 0,
  focused       INTEGER NOT NULL DEFAULT 0,
  offscreen     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (frame_id, element_index)
);
CREATE INDEX IF NOT EXISTS idx_frame_elements ON frame_elements(frame_id);

CREATE TABLE IF NOT EXISTS frame_annotations (
  annotation_id TEXT PRIMARY KEY,
  frame_id   TEXT NOT NULL REFERENCES frames(frame_id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('box','arrow','note')),
  x1 REAL NOT NULL, y1 REAL NOT NULL, x2 REAL NOT NULL, y2 REAL NOT NULL,
  text          TEXT,
  color         TEXT NOT NULL DEFAULT 'accent',
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_frame_annotations ON frame_annotations(frame_id);
```

## Ingest

- Accept `frame.elements`; filter to finite rects with `width > 0 && height > 0`.
- Cap 200 elements. Cap `name`/`value` at 300 chars, `role` at 80.
- Store elements for a new frame.
- On a dedupe update, keep the first stored geometry to avoid rewriting up to
  200 rows on every re-sighting. If no geometry is stored yet and the frame
  carries one, fill it in once. Absent or empty arrays never clear geometry.
- Re-redact element names/values at ingest with the same rule bank as content;
  a local client must not bypass the daemon redaction boundary. Element geometry
  never feeds the content hash.
- Chat/CLI frames have no elements.
- Do not include elements in the content hash.

## Capture agent

- In `New-SeenCaptureFrame`, accept `-Elements` and include `elements` in the
  posted frame.
- Pass the raw node list from `Get-SeenUiaRawFrame` through `capture.ps1`.
- Include only nodes with a non-empty rect; map `controlType` to `role`,
  `rect.x/y/w/h`, `index`, `depth`, `focused`, `offscreen`.
- Cap 200. Keep the existing JSON depth and ASCII conversion.
- The raw journal already has nodes; this is the production-frame copy.

## API

Extend `GET /api/snapshots/:id` to return `FrameDetail` (adds `elements`,
`annotations`; existing `frame`, `before`, `after` remain).

Add:

- `POST /api/snapshots/:id/annotations`
  - body `AnnotateInput`
  - validate kind, x1/y1/x2/y2 finite and clamped to `[0,1]`, text <= 500,
    color in the three values
  - 404 if frame missing
  - returns `FrameAnnotation`
- `DELETE /api/annotations/:id`
  - returns `{ deleted: boolean }`

Add both tables to the wipe list. Do not expose annotations over MCP.

## UI

`FrameDrawer` becomes two tabs: `text` (existing) and `canvas`.

`EvidenceCanvas` props:

```ts
{
  elements: FrameElement[];
  annotations: FrameAnnotation[];
  highlightText?: string;
  busy?: boolean;
  onAdd: (input: AnnotateInput) => Promise<void>;
  onDelete: (annotationId: string) => Promise<void>;
}
```

Behavior:

- Render controls as SVG rects. Color by role family. Show labels for rects
  large enough to fit a short label; hover shows name/value/role.
- Highlight elements whose name or value contains the highlight text, or a
  distinctive token from it. Show one callout with the matched text and an
  arrow to the first match. Highlighted rects use the accent color.
- Toolbar: select, box, arrow, note, delete. Drag to draw box/arrow. Note uses
  a small composer input and anchors at the click point. Delete selects an
  annotation and removes it. Persist via `onAdd`/`onDelete`; optimistic render.
- If `elements.length === 0`, show a compact empty state: "This frame was
  captured before geometry was enabled." Do not offer drawing on nothing.
- Escape cancels an in-progress shape. The canvas must not trap keyboard input
  in the rest of the drawer.
- The canvas is decorative evidence, not an interactive remote control. No
  clicks are sent to the desktop.

`openFrame(id, options?: { highlightText?: string })` in `UiProvider`.
Wiki fact source buttons pass the fact text as `highlightText`. Other callers
keep the old one-argument form.

## Write scopes

Backend owner: `src/db/schema.ts`, `src/db/index.ts`, `src/memory/ingest.ts`,
`src/api/routes.ts`, `agent/windows/lib.ps1`, `agent/windows/capture.ps1`,
`tests/canvas-*.test.ts`.

Frontend owner: `web/src/components/EvidenceCanvas.tsx`,
`web/src/components/FrameDrawer.tsx`, `web/src/components/UiProvider.tsx`,
`web/src/pages/WikiPage.tsx`, `web/src/styles.css`, and any `web/src/lib/api.ts`
type-only additions needed for the new response.

Lead owns `shared/types.ts`, this contract, integration, verification and docs.
