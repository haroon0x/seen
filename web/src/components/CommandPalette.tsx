import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  Clock3,
  Command,
  LayoutDashboard,
  Loader2,
  MessageSquareText,
  Network,
  Search as SearchIcon,
  Settings2,
  Sparkles,
} from "lucide-react";
import type { SearchResponse, FrameHit } from "@shared/types";
import { api } from "../lib/api";
import { useDebounced } from "../lib/hooks";
import { appTone, dateShort, truncate } from "../lib/format";
import { AppIcon } from "./AppIcon";
import { Kbd, cx } from "./primitives";

interface Item {
  id: string;
  label: string;
  meta?: string;
  excerpt?: string;
  icon?: React.ReactNode;
  app?: string;
  kind: "nav" | "ask" | "frame" | "wiki" | "chronicle";
  action: () => void;
}

const NAV = [
  { to: "/", label: "Today", icon: LayoutDashboard },
  { to: "/ask", label: "Ask Seen", icon: MessageSquareText },
  { to: "/timeline", label: "Timeline", icon: Clock3 },
  { to: "/wiki", label: "Wiki", icon: Network },
  { to: "/search", label: "Search memory", icon: SearchIcon },
  { to: "/settings", label: "Settings", icon: Settings2 },
];

export function CommandPalette({
  open,
  onClose,
  onOpenFrame,
}: {
  open: boolean;
  onClose: () => void;
  onOpenFrame: (id: string) => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query, 180);
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setResults(null);
    setSelected(0);
    window.setTimeout(() => inputRef.current?.focus(), 30);
  }, [open]);

  useEffect(() => {
    if (!open || debounced.trim().length < 2) {
      setResults(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api<SearchResponse>(`/api/search?q=${encodeURIComponent(debounced)}&limit=6`)
      .then((data) => {
        if (!cancelled) setResults(data);
      })
      .catch(() => {
        if (!cancelled) setResults(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced, open]);

  const items = useMemo<Item[]>(() => {
    const needle = query.trim();
    const list: Item[] = [];
    if (needle) {
      list.push({
        id: "ask",
        kind: "ask",
        label: `Ask Seen: “${truncate(needle, 64)}”`,
        meta: "ask",
        icon: <Sparkles size={16} strokeWidth={1.5} />,
        action: () => navigate(`/ask?q=${encodeURIComponent(needle)}`),
      });
    }
    for (const item of NAV) {
      if (needle && !item.label.toLowerCase().includes(needle.toLowerCase())) continue;
      list.push({
        id: item.to,
        kind: "nav",
        label: item.label,
        meta: "go",
        icon: <item.icon size={16} strokeWidth={1.5} />,
        action: () => navigate(item.to),
      });
    }
    if (results) {
      for (const hit of results.hits.filter((h) => h.kind === "frame").slice(0, 6)) {
        list.push(frameItem(hit, onOpenFrame));
      }
      for (const page of results.wiki.slice(0, 3)) {
        list.push({
          id: `wiki:${page.slug}`,
          kind: "wiki",
          label: page.title,
          meta: `${page.type} · ${page.mentionCount} mentions`,
          excerpt: page.summary,
          icon: <Network size={16} strokeWidth={1.5} />,
          action: () => navigate(`/wiki/${encodeURIComponent(page.slug)}`),
        });
      }
      for (const chronicle of results.chronicles.slice(0, 2)) {
        list.push({
          id: chronicle.chronicleId,
          kind: "chronicle",
          label: `${chronicle.level} · ${chronicle.periodKey}`,
          meta: "summary",
          excerpt: chronicle.summaryText,
          icon: <Clock3 size={16} strokeWidth={1.5} />,
          action: () => navigate("/timeline"),
        });
      }
    }
    return list;
  }, [query, results, navigate, onOpenFrame]);

  useEffect(() => {
    setSelected(0);
  }, [items.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSelected((value) => (items.length ? (value + 1) % items.length : 0));
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSelected((value) => (items.length ? (value - 1 + items.length) % items.length : 0));
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const item = items[selected];
        if (item) {
          item.action();
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, items, selected, onClose]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${selected}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  if (!open) return null;

  return (
    <div
      className="palette-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-search">
          <SearchIcon size={18} strokeWidth={1.4} className="palette-search-icon" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search memory, jump, or ask…"
            spellCheck={false}
          />
          {loading ? <Loader2 size={16} className="spin muted" /> : <Kbd>esc</Kbd>}
        </div>
        <div className="palette-list" ref={listRef}>
          {items.length === 0 ? (
            <div className="palette-empty">
              {trimmed(query) ? "No matches yet." : "Type to search your memory."}
            </div>
          ) : (
            items.map((item, index) => (
              <button
                key={item.id}
                type="button"
                data-index={index}
                className={cx("palette-item", index === selected && "is-selected", `kind-${item.kind}`)}
                onMouseEnter={() => setSelected(index)}
                onClick={() => {
                  item.action();
                  onClose();
                }}
              >
                <span className={cx("palette-icon", item.app && `tone-${appTone(item.app)}`)}>
                  {item.app ? <AppIcon app={item.app} size={28} /> : item.icon}
                </span>
                <span className="palette-copy">
                  <span className="palette-label">{item.label}</span>
                  {item.excerpt ? <span className="palette-excerpt">{item.excerpt}</span> : null}
                </span>
                <span className="palette-meta">
                  {item.meta}
                  <ArrowRight size={13} strokeWidth={1.5} />
                </span>
              </button>
            ))
          )}
        </div>
        <div className="palette-foot">
          <span>
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> move
          </span>
          <span>
            <Kbd>↵</Kbd> open
          </span>
          <span className="palette-foot-brand">
            <Command size={12} strokeWidth={1.5} /> seen
          </span>
        </div>
      </div>
    </div>
  );
}

function frameItem(hit: FrameHit, onOpenFrame: (id: string) => void): Item {
  return {
    id: hit.frameId,
    kind: "frame",
    app: hit.app,
    label: hit.windowTitle || hit.app,
    meta: `${hit.domain ?? hit.app} · ${dateShort(hit.lastSeenAt)}`,
    excerpt: hit.excerpt,
    action: () => onOpenFrame(hit.frameId),
  };
}

function trimmed(query: string): string {
  return query.trim();
}
