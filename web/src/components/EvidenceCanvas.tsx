import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { ArrowUpRight, Loader2, MousePointer2, ScanLine, Square, StickyNote, Trash2 } from "lucide-react";
import type { AnnotationColor, AnnotateInput, FrameAnnotation, FrameElement } from "@shared/types";
import { Button, Kbd, cx } from "./primitives";
import { truncate } from "../lib/format";

/**
 * EvidenceCanvas
 *
 * A reconstruction of a captured frame from UI Automation geometry. No
 * screenshots are involved and nothing is ever sent back to the desktop: this
 * is a reading and annotation surface, not a remote control.
 */

type Tool = "select" | "box" | "arrow" | "note" | "delete";
type RoleFamily = "action" | "input" | "text" | "list" | "media" | "chrome" | "neutral";

interface Point {
  x: number;
  y: number;
}

interface Bounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

interface ViewBox extends Bounds {
  padX: number;
  padY: number;
}

interface DraftShape {
  tool: "box" | "arrow";
  start: Point;
  end: Point;
}

interface NoteDraft {
  point: Point;
  text: string;
  color: AnnotationColor;
}

export interface EvidenceCanvasProps {
  elements: FrameElement[];
  annotations: FrameAnnotation[];
  highlightText?: string;
  busy?: boolean;
  onAdd: (input: AnnotateInput) => Promise<void>;
  onDelete: (annotationId: string) => Promise<void>;
}

const COLORS: Array<{ value: AnnotationColor; label: string }> = [
  { value: "accent", label: "vermilion" },
  { value: "gold", label: "gold" },
  { value: "sage", label: "sage" },
];

const TOOLS: Array<{ value: Tool; label: string; icon: ReactNode }> = [
  { value: "select", label: "select", icon: <MousePointer2 size={14} strokeWidth={1.6} /> },
  { value: "box", label: "box", icon: <Square size={14} strokeWidth={1.6} /> },
  { value: "arrow", label: "arrow", icon: <ArrowUpRight size={14} strokeWidth={1.6} /> },
  { value: "note", label: "note", icon: <StickyNote size={14} strokeWidth={1.6} /> },
  { value: "delete", label: "delete", icon: <Trash2 size={14} strokeWidth={1.6} /> },
];

const TOOL_KEYS: Record<string, Tool> = { v: "select", b: "box", a: "arrow", n: "note", x: "delete" };

/** Screen pixels below which a drag does not count as an annotation. */
const MIN_BOX_PX = 6;
const MIN_ARROW_PX = 10;
/** Keep very tall or very wide frames from becoming unreadable slivers. */
const ASPECT_MIN = 0.62;
const ASPECT_MAX = 3.4;

const STOPWORDS = new Set([
  "about",
  "after",
  "again",
  "against",
  "also",
  "among",
  "another",
  "around",
  "because",
  "been",
  "before",
  "being",
  "between",
  "both",
  "could",
  "does",
  "doing",
  "done",
  "during",
  "each",
  "either",
  "else",
  "every",
  "from",
  "further",
  "have",
  "having",
  "here",
  "hers",
  "herself",
  "himself",
  "into",
  "itself",
  "just",
  "more",
  "most",
  "much",
  "must",
  "myself",
  "never",
  "only",
  "other",
  "ought",
  "ours",
  "ourselves",
  "over",
  "same",
  "shall",
  "should",
  "some",
  "such",
  "than",
  "that",
  "theirs",
  "them",
  "themselves",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "under",
  "until",
  "very",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "with",
  "would",
  "your",
  "yours",
  "yourself",
  "yourselves",
]);

const FAMILY_ROLES: Record<RoleFamily, string[]> = {
  action: [
    "button",
    "splitbutton",
    "dropdownbutton",
    "togglebutton",
    "checkbox",
    "radiobutton",
    "menuitem",
    "tabitem",
    "tab",
    "hyperlink",
    "link",
    "combobox",
    "calendar",
    "datetimepicker",
    "datapicker",
  ],
  input: [
    "edit",
    "document",
    "textbox",
    "richtextbox",
    "passwordbox",
    "spinner",
    "slider",
    "scrollbar",
    "scrollbararrow",
    "thumb",
    "progressbar",
  ],
  text: ["text", "header", "headeritem", "label", "statictext", "caption", "titlebar", "statusbar"],
  list: ["list", "listitem", "tree", "treeitem", "dataitem", "datagrid", "grid", "table", "itemcontainer", "row"],
  media: ["image", "graphic", "picture", "thumbnail", "chart", "video", "animation"],
  chrome: [
    "window",
    "pane",
    "group",
    "custom",
    "toolbar",
    "menubar",
    "separator",
    "groupbox",
    "tabcontrol",
    "tooltip",
    "flyout",
    "dialog",
    "appbar",
    "desktop",
    "scrollview",
  ],
  neutral: [],
};

const ROLE_FAMILY = Object.entries(FAMILY_ROLES).reduce<Record<string, RoleFamily>>((families, [family, roles]) => {
  for (const role of roles) families[role] = family as RoleFamily;
  return families;
}, {});

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function normalizeRole(role: string): string {
  return role.replace(/[\s_-]+/g, "").toLowerCase();
}

function roleFamily(role: string): RoleFamily {
  return ROLE_FAMILY[normalizeRole(role ?? "")] ?? "neutral";
}

function isRenderable(element: FrameElement): boolean {
  return (
    Number.isFinite(element.x) &&
    Number.isFinite(element.y) &&
    Number.isFinite(element.width) &&
    Number.isFinite(element.height) &&
    element.width > 0 &&
    element.height > 0
  );
}

function unionBounds(elements: FrameElement[]): Bounds | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const element of elements) {
    const right = element.x + element.width;
    const bottom = element.y + element.height;
    if (element.x < minX) minX = element.x;
    if (element.y < minY) minY = element.y;
    if (right > maxX) maxX = right;
    if (bottom > maxY) maxY = bottom;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) return null;
  const width = maxX - minX;
  const height = maxY - minY;
  if (!(width > 0) || !(height > 0)) return null;
  return { minX, minY, width, height };
}

/** Union bounds plus two percent padding; extra padding keeps extreme aspect ratios readable. */
function paddedViewBox(bounds: Bounds): ViewBox {
  let padX = Math.max(2, bounds.width * 0.02);
  let padY = Math.max(2, bounds.height * 0.02);
  const ratio = bounds.width / bounds.height;
  if (ratio > ASPECT_MAX) padY = Math.max(padY, (bounds.width / ASPECT_MAX - bounds.height) / 2);
  if (ratio < ASPECT_MIN) padX = Math.max(padX, (bounds.height * ASPECT_MIN - bounds.width) / 2);
  return { ...bounds, padX, padY };
}

function tokenizeHighlight(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4 && !STOPWORDS.has(token));
  return [...new Set(tokens)].slice(0, 8);
}

function buildHighlightMatcher(highlightText?: string): ((element: FrameElement) => boolean) | null {
  const phrase = (highlightText ?? "").trim().toLowerCase();
  if (phrase.length < 2) return null;
  const tokens = tokenizeHighlight(phrase);
  return (element) => {
    const haystack = `${element.name ?? ""} ${element.value ?? ""}`.toLowerCase().trim();
    if (!haystack) return false;
    if (haystack.includes(phrase)) return true;
    return tokens.some((token) => haystack.includes(token));
  };
}

function arrowHeadPoints(tail: Point, head: Point, size: number): string {
  const angle = Math.atan2(head.y - tail.y, head.x - tail.x);
  const spread = 0.46;
  const first = angle + Math.PI - spread;
  const second = angle + Math.PI + spread;
  return [
    `${head.x},${head.y}`,
    `${head.x + Math.cos(first) * size},${head.y + Math.sin(first) * size}`,
    `${head.x + Math.cos(second) * size},${head.y + Math.sin(second) * size}`,
  ].join(" ");
}

interface StageFrame {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function frameOf(view: ViewBox): StageFrame {
  return {
    left: view.minX - view.padX,
    top: view.minY - view.padY,
    right: view.minX + view.width + view.padX,
    bottom: view.minY + view.height + view.padY,
  };
}

interface HighlightCalloutProps {
  frame: StageFrame;
  target: Point;
  count: number;
  quote: string;
  targetLabel: string;
  scale: number;
  widthPx: number;
}

function HighlightCallout({ frame, target, count, quote, targetLabel, scale, widthPx }: HighlightCalloutProps) {
  const unit = (pixels: number) => pixels / scale;
  const maxWidthPx = Math.min(250, Math.max(150, widthPx * 0.55));
  const quoteChars = Math.max(20, Math.floor((maxWidthPx - 24) / 6.2));
  const metaChars = Math.max(18, Math.floor((maxWidthPx - 24) / 5.1));
  const quoteLine = `\u201c${truncate(quote.trim(), quoteChars)}\u201d`;
  const metaLine = count > 1 ? `${truncate(targetLabel, metaChars)} \u00b7 +${count - 1} more` : truncate(targetLabel, metaChars);
  const widthPxEstimate = Math.min(maxWidthPx, Math.max(quoteLine.length * 6.2, metaLine.length * 5.1) + 26);
  const heightPx = 47;
  const width = unit(widthPxEstimate);
  const height = unit(heightPx);
  const middleX = (frame.left + frame.right) / 2;
  const middleY = (frame.top + frame.bottom) / 2;
  const left = target.x > middleX ? frame.left + unit(12) : frame.right - unit(12) - width;
  const top = target.y > middleY ? frame.top + unit(12) : frame.bottom - unit(12) - height;
  const center = { x: left + width / 2, y: top + height / 2 };
  return (
    <g className="ec-callout-group" aria-hidden="true">
      <line
        className="ec-callout-arrow"
        x1={center.x}
        y1={center.y}
        x2={target.x}
        y2={target.y}
        strokeWidth={1.2}
        vectorEffect="non-scaling-stroke"
      />
      <polygon className="ec-callout-head" points={arrowHeadPoints(center, target, unit(7))} />
      <rect className="ec-callout" x={left} y={top} width={width} height={height} rx={unit(9)} />
      <line
        className="ec-callout-tick"
        x1={left + unit(7.5)}
        y1={top + unit(11)}
        x2={left + unit(7.5)}
        y2={top + unit(heightPx - 11)}
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
      <text className="ec-callout-quote" x={left + unit(16)} y={top + unit(20)} fontSize={unit(10.5)}>
        {quoteLine}
      </text>
      <text className="ec-callout-meta" x={left + unit(16)} y={top + unit(34)} fontSize={unit(8.5)}>
        {metaLine}
      </text>
    </g>
  );
}

interface NoteMarkProps {
  anchor: Point;
  text: string;
  frame: StageFrame;
  unit: (pixels: number) => number;
  scale: number;
}

function NoteMark({ anchor, text, frame, unit, scale }: NoteMarkProps) {
  const fontPx = 10.5;
  const fontSize = unit(fontPx);
  const boxHeight = unit(22);
  const gap = unit(15);
  const edge = unit(6);
  const safeScale = scale > 0 ? scale : 1;
  const rightSpacePx = (frame.right - edge - (anchor.x + gap)) * safeScale;
  const leftSpacePx = (anchor.x - gap - (frame.left + edge)) * safeScale;
  const placeRight = rightSpacePx >= leftSpacePx;
  const availablePx = Math.max(70, placeRight ? rightSpacePx : leftSpacePx);
  const maxBoxPx = Math.min(250, availablePx);
  const maxChars = Math.max(6, Math.floor((maxBoxPx - 16) / (fontPx * 0.56)));
  const label = truncate(text.trim() || "note", maxChars);
  const boxWidth = unit(Math.min(maxBoxPx, label.length * fontPx * 0.56 + 16));
  let boxX = placeRight ? anchor.x + gap : anchor.x - gap - boxWidth;
  boxX = Math.max(frame.left + edge, Math.min(boxX, frame.right - edge - boxWidth));
  let boxY = anchor.y - boxHeight - unit(6);
  if (boxY < frame.top + edge) boxY = anchor.y + unit(9);
  boxY = Math.max(frame.top + edge, Math.min(boxY, frame.bottom - edge - boxHeight));
  const stemX = boxX > anchor.x ? boxX : boxX + boxWidth;
  return (
    <g className="ec-note">
      <line className="ec-note-stem" x1={anchor.x} y1={anchor.y} x2={stemX} y2={boxY + boxHeight / 2} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
      <circle className="ec-note-ring" cx={anchor.x} cy={anchor.y} r={unit(6)} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
      <circle className="ec-note-dot" cx={anchor.x} cy={anchor.y} r={unit(2.6)} />
      <rect className="ec-note-box" x={boxX} y={boxY} width={boxWidth} height={boxHeight} rx={unit(6)} strokeWidth={1.4} vectorEffect="non-scaling-stroke" />
      <text className="ec-note-label" x={boxX + unit(8)} y={boxY + boxHeight / 2 + fontSize * 0.36} fontSize={fontSize}>
        {label}
      </text>
      <rect className="ec-ann-hit-area" x={boxX} y={boxY} width={boxWidth} height={boxHeight} rx={unit(6)} fill="transparent" pointerEvents="all" />
      <circle className="ec-ann-hit-area" cx={anchor.x} cy={anchor.y} r={unit(12)} fill="transparent" pointerEvents="all" />
    </g>
  );
}

export function EvidenceCanvas({
  elements,
  annotations,
  highlightText,
  busy = false,
  onAdd,
  onDelete,
}: EvidenceCanvasProps) {
  const [tool, setTool] = useState<Tool>("select");
  const [color, setColor] = useState<AnnotationColor>("accent");
  const [draft, setDraft] = useState<DraftShape | null>(null);
  const [noteDraft, setNoteDraft] = useState<NoteDraft | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hovered, setHovered] = useState<FrameElement | null>(null);
  const [stageWidth, setStageWidth] = useState(0);

  const stageRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const pointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const draftRef = useRef<DraftShape | null>(null);

  const renderable = useMemo(() => elements.filter(isRenderable), [elements]);
  const bounds = useMemo(() => unionBounds(renderable), [renderable]);
  const view = useMemo(() => (bounds ? paddedViewBox(bounds) : null), [bounds]);
  const painted = useMemo(() => [...renderable].sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0)), [renderable]);
  const matcher = useMemo(() => buildHighlightMatcher(highlightText), [highlightText]);
  const hitIndices = useMemo(() => {
    const hits = new Set<number>();
    if (!matcher) return hits;
    for (const element of renderable) {
      if (matcher(element)) hits.add(element.index);
    }
    return hits;
  }, [matcher, renderable]);
  const firstHit = useMemo(() => (matcher ? (renderable.find((element) => matcher(element)) ?? null) : null), [matcher, renderable]);
  const hasGeometry = Boolean(bounds);
  const scale = view && stageWidth > 0 ? stageWidth / (view.width + view.padX * 2) : 0;
  const unit = useCallback((pixels: number) => (scale > 0 ? pixels / scale : pixels), [scale]);
  const frame = view ? frameOf(view) : null;
  const interactive = tool === "select" || tool === "delete";

  /** Normalized 0..1 point inside the element union box, from pointer coordinates. */
  const pointFromPointer = useCallback(
    (clientX: number, clientY: number): Point | null => {
      const svg = svgRef.current;
      if (!svg || !bounds) return null;
      const matrix = svg.getScreenCTM();
      if (!matrix) return null;
      const local = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
      return {
        x: clamp01((local.x - bounds.minX) / bounds.width),
        y: clamp01((local.y - bounds.minY) / bounds.height),
      };
    },
    [bounds],
  );

  const toView = useCallback(
    (point: Point): Point => {
      if (!bounds) return { x: 0, y: 0 };
      return { x: bounds.minX + point.x * bounds.width, y: bounds.minY + point.y * bounds.height };
    },
    [bounds],
  );

  useEffect(() => {
    if (!hasGeometry) return;
    const node = stageRef.current;
    if (!node) return;
    const measure = () => setStageWidth(node.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasGeometry]);

  useEffect(() => {
    if (noteDraft) noteInputRef.current?.focus();
    // Only react to the composer opening, not to every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteDraft !== null]);

  useEffect(() => {
    if (selectedId && !annotations.some((annotation) => annotation.annotationId === selectedId)) setSelectedId(null);
  }, [annotations, selectedId]);

  useEffect(() => {
    setHovered(null);
  }, [tool]);

  useEffect(() => {
    if (!busy) return;
    pointerIdRef.current = null;
    draftRef.current = null;
    setDraft(null);
  }, [busy]);

  const placeTooltip = useCallback((clientX: number, clientY: number) => {
    const tip = tipRef.current;
    const stage = stageRef.current;
    if (!tip || !stage) return;
    const rect = stage.getBoundingClientRect();
    const tipWidth = tip.offsetWidth || 220;
    const tipHeight = tip.offsetHeight || 76;
    let left = clientX - rect.left + 14;
    let top = clientY - rect.top + 14;
    if (left + tipWidth > rect.width - 8) left = Math.max(8, clientX - rect.left - tipWidth - 14);
    if (top + tipHeight > rect.height - 8) top = Math.max(8, clientY - rect.top - tipHeight - 14);
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    tip.style.opacity = "1";
  }, []);

  useEffect(() => {
    const position = pointerPosRef.current;
    if (hovered && position) placeTooltip(position.x, position.y);
  }, [hovered, placeTooltip]);

  const chooseTool = (value: Tool) => {
    setTool(value);
    setHovered(null);
    draftRef.current = null;
    setDraft(null);
    if (value !== "note") setNoteDraft(null);
  };

  const chooseColor = (value: AnnotationColor) => {
    setColor(value);
    setNoteDraft((current) => (current ? { ...current, color: value } : current));
  };

  const beginDraw = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (busy || event.button !== 0) return;
    stageRef.current?.focus({ preventScroll: true });
    setHovered(null);
    const point = pointFromPointer(event.clientX, event.clientY);
    if (tool === "select" || tool === "delete") {
      setSelectedId(null);
      return;
    }
    if (!point) return;
    if (tool === "note") {
      draftRef.current = null;
      setDraft(null);
      setNoteDraft({ point, text: "", color });
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    pointerIdRef.current = event.pointerId;
    setNoteDraft(null);
    setSelectedId(null);
    const next: DraftShape = { tool, start: point, end: point };
    draftRef.current = next;
    setDraft(next);
  };

  const moveDraw = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (pointerIdRef.current !== event.pointerId) return;
    const current = draftRef.current;
    if (!current) return;
    const point = pointFromPointer(event.clientX, event.clientY);
    if (!point) return;
    const next: DraftShape = { ...current, end: point };
    draftRef.current = next;
    setDraft(next);
  };

  const finishDraw = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (pointerIdRef.current !== event.pointerId) return;
    pointerIdRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // the browser may have released it already
    }
    const shape = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (!shape || !bounds || busy) return;
    const dx = (shape.end.x - shape.start.x) * bounds.width;
    const dy = (shape.end.y - shape.start.y) * bounds.height;
    if (shape.tool === "box" ? Math.abs(dx) < MIN_BOX_PX || Math.abs(dy) < MIN_BOX_PX : Math.hypot(dx, dy) < MIN_ARROW_PX) return;
    const input: AnnotateInput = {
      kind: shape.tool,
      x1: shape.start.x,
      y1: shape.start.y,
      x2: shape.end.x,
      y2: shape.end.y,
      color,
    };
    void onAdd(input).catch(() => undefined);
  };

  const cancelDraw = () => {
    pointerIdRef.current = null;
    draftRef.current = null;
    setDraft(null);
  };

  const submitNote = () => {
    if (!noteDraft || busy) return;
    const text = noteDraft.text.trim();
    if (!text) return;
    const point = noteDraft.point;
    void onAdd({
      kind: "note",
      x1: point.x,
      y1: point.y,
      x2: point.x,
      y2: point.y,
      text,
      color: noteDraft.color,
    }).catch(() => undefined);
    setNoteDraft(null);
  };

  const deleteAnnotation = (annotation: FrameAnnotation) => {
    if (busy) return;
    setSelectedId((current) => (current === annotation.annotationId ? null : current));
    setHovered(null);
    void onDelete(annotation.annotationId).catch(() => undefined);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const typing = Boolean(target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable));
    if (event.key === "Escape") {
      if (draft || noteDraft || selectedId) {
        event.preventDefault();
        event.stopPropagation();
        cancelDraw();
        setNoteDraft(null);
        setSelectedId(null);
        setHovered(null);
      }
      return;
    }
    if (typing) return;
    if ((event.key === "Delete" || event.key === "Backspace") && selectedId) {
      const annotation = annotations.find((item) => item.annotationId === selectedId);
      if (annotation) {
        event.preventDefault();
        event.stopPropagation();
        deleteAnnotation(annotation);
      }
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const nextTool = TOOL_KEYS[event.key.toLowerCase()];
    if (nextTool) {
      event.preventDefault();
      chooseTool(nextTool);
    }
  };

  const annotationList = annotations.length ? (
    <ul className="ec-chips" aria-label="Annotations on this frame">
      {annotations.map((annotation) => {
        const isSelected = annotation.annotationId === selectedId;
        const label =
          annotation.kind === "note"
            ? annotation.text?.trim() || "note"
            : annotation.kind === "box"
              ? "boxed region"
              : "arrow";
        return (
          <li key={annotation.annotationId}>
            <span className={cx("ec-chip", `ec-color-${annotation.color}`, isSelected && "is-selected")}>
              <button
                type="button"
                className="ec-chip-select"
                aria-pressed={isSelected}
                title={annotation.kind === "note" ? annotation.text ?? "" : `select ${annotation.kind}`}
                onClick={() => setSelectedId(isSelected ? null : annotation.annotationId)}
              >
                <span className="ec-chip-dot" />
                <span className="ec-chip-text">{label}</span>
              </button>
              <button
                type="button"
                className="ec-chip-remove"
                aria-label={`Delete ${annotation.kind} annotation`}
                title="delete annotation"
                disabled={busy}
                onClick={() => deleteAnnotation(annotation)}
              >
                <Trash2 size={11} strokeWidth={1.7} />
              </button>
            </span>
          </li>
        );
      })}
    </ul>
  ) : null;

  if (!bounds || !view || !frame) {
    return (
      <div className="evidence-canvas is-empty">
        <div className="ec-empty">
          <span className="ec-empty-icon" aria-hidden="true">
            <ScanLine size={16} strokeWidth={1.6} />
          </span>
          <p>This frame was captured before geometry was enabled.</p>
          <span className="muted small">Newer captures include a control map you can read and annotate.</span>
        </div>
      </div>
    );
  }

  const viewBox = `${frame.left} ${frame.top} ${frame.right - frame.left} ${frame.bottom - frame.top}`;
  const draftStart = draft ? toView(draft.start) : null;
  const draftEnd = draft ? toView(draft.end) : null;
  const firstHitCenter = firstHit
    ? toView({ x: (firstHit.x + firstHit.width / 2 - bounds.minX) / bounds.width, y: (firstHit.y + firstHit.height / 2 - bounds.minY) / bounds.height })
    : null;
  const firstHitLabel = firstHit ? firstHit.name?.trim() || firstHit.value?.trim() || firstHit.role || "control" : "";
  const noteAnchor = noteDraft ? toView(noteDraft.point) : null;

  return (
    <div className={cx("evidence-canvas", busy && "is-busy")} aria-busy={busy} onKeyDown={handleKeyDown}>
      <div className="ec-toolbar" role="toolbar" aria-label="Annotation tools">
        <div className="ec-tools" role="group">
          {TOOLS.map((item) => (
            <button
              key={item.value}
              type="button"
              className={cx("ec-tool", item.value === "delete" && "is-danger", tool === item.value && "is-active")}
              aria-label={`${item.label} tool`}
              aria-pressed={tool === item.value}
              title={`${item.label} tool`}
              disabled={busy}
              onClick={() => chooseTool(item.value)}
            >
              {item.icon}
              <span className="ec-tool-label">{item.label}</span>
            </button>
          ))}
        </div>
        <div className="ec-colors" role="group" aria-label="Mark color">
          {COLORS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={cx("ec-swatch", color === option.value && "is-active")}
              data-color={option.value}
              aria-label={`${option.label} marks`}
              aria-pressed={color === option.value}
              title={`${option.label} marks`}
              disabled={busy}
              onClick={() => chooseColor(option.value)}
            />
          ))}
        </div>
        <span className="ec-status" aria-live="polite">
          {busy ? (
            <>
              <Loader2 size={12} className="spin" /> saving
            </>
          ) : matcher ? (
            hitIndices.size ? (
              <span className="ec-status-hit">{hitIndices.size} match{hitIndices.size === 1 ? "" : "es"}</span>
            ) : (
              "no matching control"
            )
          ) : tool === "select" ? (
            "hover a control to inspect it"
          ) : tool === "delete" ? (
            "click a mark to remove it"
          ) : tool === "note" ? (
            "click the map to place a note"
          ) : (
            "drag across the map to draw"
          )}
        </span>
      </div>

      <div className="ec-stage" ref={stageRef} tabIndex={0}>
        <svg
          ref={svgRef}
          className="ec-svg"
          viewBox={viewBox}
          role="img"
          aria-label={`Reconstructed control map with ${renderable.length} controls${hitIndices.size ? `, ${hitIndices.size} highlighted` : ""}`}
          onPointerDown={beginDraw}
          onPointerMove={moveDraw}
          onPointerUp={finishDraw}
          onPointerCancel={cancelDraw}
        >
          <g className="ec-elements">
            {painted.map((element) => {
              const hit = hitIndices.has(element.index);
              return (
                <rect
                  key={element.index}
                  className={cx(
                    "ec-el",
                    `ec-role-${roleFamily(element.role)}`,
                    hit && "is-hit",
                    element.focused && "is-focused",
                    element.offscreen && "is-offscreen",
                  )}
                  x={element.x}
                  y={element.y}
                  width={element.width}
                  height={element.height}
                  rx={Math.min(unit(2), element.width / 2, element.height / 2)}
                  vectorEffect="non-scaling-stroke"
                  onPointerEnter={(event) => {
                    if (tool !== "select" || busy) return;
                    pointerPosRef.current = { x: event.clientX, y: event.clientY };
                    setHovered(element);
                  }}
                  onPointerLeave={() => setHovered(null)}
                />
              );
            })}
          </g>

          {scale > 0 ? (
            <g className="ec-labels" aria-hidden="true">
              {painted.map((element) => {
                const label = (element.name ?? "").trim() || (element.value ?? "").trim() || (element.role ?? "").trim();
                if (!label) return null;
                const screenWidth = element.width * scale;
                const screenHeight = element.height * scale;
                if (screenWidth < 30 || screenHeight < 13) return null;
                const maxChars = Math.floor((screenWidth - 8) / (9.5 * 0.58));
                if (maxChars < 3) return null;
                const hit = hitIndices.has(element.index);
                const fontSize = unit(9.5);
                return (
                  <text
                    key={element.index}
                    className={cx("ec-label", hit && "is-hit")}
                    x={element.x + unit(4)}
                    y={element.y + unit(3.5) + fontSize}
                    fontSize={fontSize}
                  >
                    {truncate(label, maxChars)}
                  </text>
                );
              })}
            </g>
          ) : null}

          <g className="ec-annotations" style={{ pointerEvents: interactive ? "auto" : "none" }}>
            {annotations.map((annotation) => {
              const left = bounds.minX + Math.min(annotation.x1, annotation.x2) * bounds.width;
              const top = bounds.minY + Math.min(annotation.y1, annotation.y2) * bounds.height;
              const width = Math.abs(annotation.x2 - annotation.x1) * bounds.width;
              const height = Math.abs(annotation.y2 - annotation.y1) * bounds.height;
              const tail = { x: bounds.minX + annotation.x1 * bounds.width, y: bounds.minY + annotation.y1 * bounds.height };
              const head = { x: bounds.minX + annotation.x2 * bounds.width, y: bounds.minY + annotation.y2 * bounds.height };
              const isSelected = annotation.annotationId === selectedId;
              return (
                <g
                  key={annotation.annotationId}
                  className={cx("ec-annotation", `ec-color-${annotation.color}`, isSelected && "is-selected")}
                  onPointerDown={(event) => {
                    if (!interactive) return;
                    event.stopPropagation();
                    stageRef.current?.focus({ preventScroll: true });
                    if (tool === "delete") deleteAnnotation(annotation);
                    else setSelectedId(annotation.annotationId);
                  }}
                >
                  {annotation.kind === "box" ? (
                    <>
                      <rect
                        className="ec-ann-box"
                        x={left}
                        y={top}
                        width={width}
                        height={height}
                        rx={unit(3)}
                        strokeWidth={1.7}
                        vectorEffect="non-scaling-stroke"
                      />
                      <rect className="ec-ann-hit-area" x={left} y={top} width={width} height={height} fill="transparent" pointerEvents="all" />
                    </>
                  ) : null}
                  {annotation.kind === "arrow" ? (
                    <>
                      <line
                        className="ec-ann-arrow"
                        x1={tail.x}
                        y1={tail.y}
                        x2={head.x}
                        y2={head.y}
                        strokeWidth={1.7}
                        vectorEffect="non-scaling-stroke"
                      />
                      {Math.hypot(head.x - tail.x, head.y - tail.y) > unit(6) ? (
                        <polygon className="ec-ann-head" points={arrowHeadPoints(tail, head, unit(8))} />
                      ) : null}
                      <line
                        className="ec-ann-hit-line"
                        x1={tail.x}
                        y1={tail.y}
                        x2={head.x}
                        y2={head.y}
                        strokeWidth={14}
                        vectorEffect="non-scaling-stroke"
                      />
                    </>
                  ) : null}
                  {annotation.kind === "note" ? (
                    <NoteMark anchor={head} text={annotation.text ?? ""} frame={frame} unit={unit} scale={scale} />
                  ) : null}
                </g>
              );
            })}
          </g>

          {draft && draftStart && draftEnd ? (
            <g className="ec-draft" aria-hidden="true">
              {draft.tool === "box" ? (
                <rect
                  x={Math.min(draftStart.x, draftEnd.x)}
                  y={Math.min(draftStart.y, draftEnd.y)}
                  width={Math.abs(draftEnd.x - draftStart.x)}
                  height={Math.abs(draftEnd.y - draftStart.y)}
                  rx={unit(3)}
                  strokeWidth={1.5}
                  vectorEffect="non-scaling-stroke"
                />
              ) : (
                <>
                  <line
                    className="ec-draft-line"
                    x1={draftStart.x}
                    y1={draftStart.y}
                    x2={draftEnd.x}
                    y2={draftEnd.y}
                    strokeWidth={1.5}
                    vectorEffect="non-scaling-stroke"
                  />
                  <polygon className="ec-draft-head" points={arrowHeadPoints(draftStart, draftEnd, unit(8))} />
                </>
              )}
            </g>
          ) : null}

          {noteAnchor ? (
            <g className="ec-note-anchor" aria-hidden="true">
              <circle className="ec-note-ring" cx={noteAnchor.x} cy={noteAnchor.y} r={unit(8)} strokeWidth={1.4} vectorEffect="non-scaling-stroke" />
              <circle className="ec-note-dot" cx={noteAnchor.x} cy={noteAnchor.y} r={unit(3)} />
            </g>
          ) : null}

          {firstHit && firstHitCenter && hitIndices.size && scale > 0 ? (
            <HighlightCallout
              frame={frame}
              target={firstHitCenter}
              count={hitIndices.size}
              quote={highlightText ?? ""}
              targetLabel={firstHitLabel}
              scale={scale}
              widthPx={stageWidth}
            />
          ) : null}
        </svg>

        {hovered ? (
          <div className="ec-tooltip" ref={tipRef} role="status">
            <span className="ec-tooltip-role">
              {hovered.role || "unknown control"}
              {hovered.focused ? " \u00b7 focused" : ""}
              {hovered.offscreen ? " \u00b7 offscreen" : ""}
            </span>
            {hovered.name?.trim() ? <strong className="ec-tooltip-name">{truncate(hovered.name.trim(), 140)}</strong> : null}
            {hovered.value?.trim() ? <span className="ec-tooltip-value">{truncate(hovered.value.trim(), 240)}</span> : null}
            <span className="ec-tooltip-geo">
              {Math.round(hovered.x)}, {Math.round(hovered.y)} · {Math.round(hovered.width)}×{Math.round(hovered.height)}
              {typeof hovered.depth === "number" ? ` \u00b7 depth ${hovered.depth}` : ""}
            </span>
          </div>
        ) : null}
      </div>

      {noteDraft ? (
        <div className="ec-note-composer" role="group" aria-label="New note">
          <StickyNote size={14} strokeWidth={1.6} className="ec-note-icon" aria-hidden="true" />
          <input
            ref={noteInputRef}
            value={noteDraft.text}
            maxLength={500}
            placeholder="write a note for this frame…"
            onChange={(event) => setNoteDraft((current) => (current ? { ...current, text: event.target.value } : current))}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                submitNote();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setNoteDraft(null);
              }
            }}
          />
          <span className="ec-note-pos">
            {Math.round(noteDraft.point.x * 100)}% · {Math.round(noteDraft.point.y * 100)}%
          </span>
          <span className={cx("ec-note-swatch", `ec-color-${noteDraft.color}`)} aria-hidden="true" />
          <div className="ec-note-actions">
            <Button variant="primary" size="sm" onClick={submitNote} disabled={busy || !noteDraft.text.trim()}>
              add note
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setNoteDraft(null)}>
              cancel
            </Button>
          </div>
        </div>
      ) : null}

      <div className="ec-foot">
        <span className="ec-hint">
          <Kbd>v</Kbd> <Kbd>b</Kbd> <Kbd>a</Kbd> <Kbd>n</Kbd> tools · <Kbd>esc</Kbd> cancel · <Kbd>del</Kbd> remove selected
        </span>
        <span className="ec-foot-note">
          {renderable.length} controls · {annotations.length} mark{annotations.length === 1 ? "" : "s"} · reconstructed, never a screenshot
        </span>
      </div>

      {annotationList}
    </div>
  );
}
