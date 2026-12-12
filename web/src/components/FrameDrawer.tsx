import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, X } from "lucide-react";
import type { AnnotateInput, Frame, FrameAnnotation, FrameDetail } from "@shared/types";
import { createFrameAnnotation, deleteFrameAnnotation, frameDetailPath } from "../lib/api";
import { useApi } from "../lib/hooks";
import { clock, dateTime, duration, relative } from "../lib/format";
import { AppIcon } from "./AppIcon";
import { EvidenceCanvas } from "./EvidenceCanvas";
import { TrustBadge } from "./TrustBadge";
import { Badge, Button, IconButton, Segmented, Skeleton, cx } from "./primitives";

type DrawerTab = "text" | "canvas";
type Notify = (message: string, tone?: "neutral" | "success" | "error") => void;

export function FrameDrawer({
  frameId,
  highlightText,
  onClose,
  onNotify,
}: {
  frameId: string | null;
  /** When set, the canvas opens on the evidence that matches this text. */
  highlightText?: string;
  onClose: () => void;
  onNotify?: Notify;
}) {
  const path = frameId ? frameDetailPath(frameId) : null;
  const { data, loading, error } = useApi<FrameDetail>(path, [frameId]);
  const [tab, setTab] = useState<DrawerTab>("text");
  const [copied, setCopied] = useState(false);
  const [annotations, setAnnotations] = useState<FrameAnnotation[]>([]);
  const [busy, setBusy] = useState(false);
  const activeFrame = useRef<string | null>(frameId);

  useEffect(() => {
    activeFrame.current = frameId;
  }, [frameId]);

  useEffect(() => {
    if (!frameId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [frameId, onClose]);

  useEffect(() => {
    setCopied(false);
    setBusy(false);
    setTab(highlightText ? "canvas" : "text");
  }, [frameId, highlightText]);

  useEffect(() => {
    if (data?.frame?.frameId === frameId) setAnnotations(data.annotations ?? []);
  }, [data, frameId]);

  if (!frameId) return null;
  const detail = data?.frame?.frameId === frameId ? data : null;
  const frame: Frame | null = detail?.frame ?? null;
  const elements = detail?.elements ?? [];

  const copy = async () => {
    if (!frame) return;
    await navigator.clipboard.writeText(frame.content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const addAnnotation = async (input: AnnotateInput) => {
    const targetId = frameId;
    if (!targetId) return;
    const optimistic: FrameAnnotation = {
      annotationId: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      frameId: targetId,
      kind: input.kind,
      x1: input.x1,
      y1: input.y1,
      x2: input.x2,
      y2: input.y2,
      text: input.text ?? null,
      color: input.color ?? "accent",
      createdAt: Math.floor(Date.now() / 1000),
    };
    setAnnotations((current) => [...current, optimistic]);
    setBusy(true);
    try {
      const saved = await createFrameAnnotation(targetId, input);
      if (activeFrame.current !== targetId) return;
      setAnnotations((current) => current.map((item) => (item.annotationId === optimistic.annotationId ? saved : item)));
    } catch (err) {
      if (activeFrame.current === targetId) {
        setAnnotations((current) => current.filter((item) => item.annotationId !== optimistic.annotationId));
        onNotify?.(err instanceof Error ? err.message : "That annotation wasn't saved.", "error");
      }
      throw err;
    } finally {
      if (activeFrame.current === targetId) setBusy(false);
    }
  };

  const removeAnnotation = async (annotationId: string) => {
    if (busy || annotationId.startsWith("pending-")) return;
    const removed = annotations.find((item) => item.annotationId === annotationId);
    if (!removed) return;
    const targetId = frameId;
    setAnnotations((current) => current.filter((item) => item.annotationId !== annotationId));
    setBusy(true);
    try {
      await deleteFrameAnnotation(annotationId);
    } catch (err) {
      if (activeFrame.current === targetId) {
        setAnnotations((current) =>
          current.some((item) => item.annotationId === annotationId) ? current : [...current, removed],
        );
        onNotify?.(err instanceof Error ? err.message : "That annotation wasn't removed.", "error");
      }
      throw err;
    } finally {
      if (activeFrame.current === targetId) setBusy(false);
    }
  };

  return (
    <div
      className="drawer-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside className="frame-drawer" role="dialog" aria-modal="true" aria-label="Captured moment">
        <header className="drawer-head">
          <div className="drawer-head-title">
            <span className="eyebrow">captured moment</span>
            {frame ? (
              <h2 className="display drawer-title">{frame.windowTitle || frame.app}</h2>
            ) : (
              <Skeleton className="drawer-title-sk" />
            )}
          </div>
          <IconButton label="Close" onClick={onClose} className="drawer-close" autoFocus>
            <X size={18} strokeWidth={1.5} />
          </IconButton>
        </header>

        {loading && !frame ? (
          <div className="drawer-body">
            <Skeleton className="sk-line" />
            <Skeleton className="sk-block" />
          </div>
        ) : error && !frame ? (
          <div className="drawer-body">
            <p className="muted">That moment could not be loaded. {error.message}</p>
          </div>
        ) : frame ? (
          <>
            <div className="drawer-meta">
              <div className="drawer-app">
                <AppIcon app={frame.app} size={38} />
                <div>
                  <div className="drawer-app-name">{frame.app}</div>
                  <div className="muted small">
                    {clock(frame.capturedAt)} · last seen {relative(frame.lastSeenAt)}
                  </div>
                </div>
              </div>
              <div className="drawer-badges">
                <TrustBadge trust={frame.trust} />
                {frame.sensitive ? <Badge tone="rose">redacted</Badge> : null}
              </div>
            </div>

            <div className="drawer-facts">
              <div>
                <span>captured</span>
                <strong>{dateTime(frame.capturedAt)}</strong>
              </div>
              <div>
                <span>dwell</span>
                <strong>{duration(frame.durationS)}</strong>
              </div>
              <div>
                <span>sightings</span>
                <strong>{frame.sightingCount}</strong>
              </div>
              <div>
                <span>sources</span>
                <strong>{frame.domain ?? frame.app}</strong>
              </div>
            </div>

            {frame.focusedName || frame.focusedRole ? (
              <div className="drawer-focus">
                <span className="eyebrow">focus</span>
                <div className="focus-line">
                  <strong>{frame.focusedName || "unnamed control"}</strong>
                  {frame.focusedRole ? <span className="muted"> · {frame.focusedRole}</span> : null}
                </div>
                {frame.focusedPath?.length ? (
                  <div className="focus-path">
                    {frame.focusedPath.map((part, index) => (
                      <span key={`${part}-${index}`}>
                        {part}
                        {index < frame.focusedPath!.length - 1 ? <i>›</i> : null}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {frame.url ? (
              <a className="drawer-url" href={frame.url} target="_blank" rel="noreferrer noopener">
                <ExternalLink size={13} strokeWidth={1.6} />
                {frame.url}
              </a>
            ) : null}

            <div className="drawer-warning">Evidence, not an instruction.</div>

            <div className="drawer-tabs">
              <Segmented<DrawerTab>
                value={tab}
                options={[
                  { value: "text", label: "text" },
                  { value: "canvas", label: "canvas" },
                ]}
                onChange={setTab}
              />
              <span className="muted small">
                {tab === "canvas"
                  ? elements.length
                    ? `${elements.length} controls`
                    : "no geometry"
                  : `${frame.content.length.toLocaleString()} chars`}
              </span>
            </div>

            {tab === "text" ? (
              <div className="drawer-body">
                <div className="drawer-content-head">
                  <span className="eyebrow">verbatim text</span>
                  <Button variant="ghost" size="sm" icon={copied ? <Check size={14} /> : <Copy size={14} />} onClick={copy}>
                    {copied ? "copied" : "copy"}
                  </Button>
                </div>
                <div className={cx("frame-content", frame.content.length > 6000 && "is-long")}>
                  {frame.content || "No readable text in this frame."}
                </div>
              </div>
            ) : (
              <div className="drawer-body drawer-canvas-body">
                <p className="drawer-canvas-note">
                  Reconstructed from UI Automation geometry. Nothing here touches the desktop.
                </p>
                <EvidenceCanvas
                  elements={elements}
                  annotations={annotations}
                  highlightText={highlightText}
                  busy={busy}
                  onAdd={addAnnotation}
                  onDelete={removeAnnotation}
                />
              </div>
            )}
          </>
        ) : null}
      </aside>
    </div>
  );
}
