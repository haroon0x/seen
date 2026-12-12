import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Network, Search, Sparkles } from "lucide-react";
import type { PublicSettings, WikiPageStub } from "@shared/types";
import { api } from "../lib/api";
import { useApi, useDebounced } from "../lib/hooks";
import { relative, truncate } from "../lib/format";
import { useUi } from "../components/UiProvider";
import { Badge, Bezel, Button, EmptyState, PageHeader, Segmented, Skeleton } from "../components/primitives";

const TYPES = [
  { value: "all", label: "all" },
  { value: "person", label: "people" },
  { value: "project", label: "projects" },
  { value: "topic", label: "topics" },
  { value: "tool", label: "tools" },
  { value: "org", label: "orgs" },
];

export function WikiHome() {
  const [type, setType] = useState("all");
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query, 220);
  const pages = useApi<WikiPageStub[]>(
    `/api/wiki?limit=200${type !== "all" ? `&type=${type}` : ""}${debounced.trim() ? `&q=${encodeURIComponent(debounced.trim())}` : ""}`,
    [type, debounced],
  );
  const settings = useApi<PublicSettings>("/api/settings");
  const { toast } = useUi();
  const [building, setBuilding] = useState(false);

  const build = async () => {
    setBuilding(true);
    try {
      const result = await api<{ pages: number; facts: number; loops?: number; skipped?: string }>("/api/wiki/build", {
        method: "POST",
        body: JSON.stringify({ hours: 72 }),
      });
      if (result.skipped) toast("Connect a model before building the wiki", "error");
      else toast(`built ${result.pages} pages, ${result.facts} facts, ${result.loops ?? 0} open loops`, "success");
      pages.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "wiki build failed", "error");
    } finally {
      setBuilding(false);
    }
  };

  const grouped = pages.data ?? [];
  const people = grouped.filter((page) => page.type === "person").length;
  const projects = grouped.filter((page) => page.type === "project").length;

  return (
    <div className="page wiki-page">
      <PageHeader
        eyebrow={
          <span className="inline-eyebrow">
            <Network size={12} strokeWidth={1.6} /> the entity axis
          </span>
        }
        title="Wiki"
        subtitle={
          settings.data?.llm.configured
            ? `${grouped.length} pages · ${people} ${people === 1 ? "person" : "people"} · ${projects} ${projects === 1 ? "project" : "projects"}`
            : "Connect a model to build pages."
        }
        actions={
          <Button variant="soft" size="sm" icon={<Sparkles size={14} strokeWidth={1.5} />} onClick={build} loading={building}>
            build from recent
          </Button>
        }
      />

      <div className="wiki-toolbar">
        <div className="wiki-search">
          <Search size={16} strokeWidth={1.5} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search people, projects, tools…"
            aria-label="Search wiki"
          />
        </div>
        <Segmented value={type} options={TYPES} onChange={setType} />
      </div>

      {pages.loading && !pages.data ? (
        <div className="wiki-grid">
          {[1, 2, 3, 4, 5, 6].map((key) => (
            <Skeleton key={key} className="sk-wiki-card" />
          ))}
        </div>
      ) : grouped.length ? (
        <div className="wiki-grid">
          {grouped.map((page) => (
            <Link key={page.slug} to={`/wiki/${encodeURIComponent(page.slug)}`} className="wiki-card-link">
              <Bezel coreClassName="wiki-card">
                <div className="wiki-card-top">
                  <span className={`entity-glyph type-${page.type}`}>{page.title.slice(0, 1).toUpperCase()}</span>
                  <Badge tone={typeTone(page.type)}>{page.type}</Badge>
                </div>
                <h2 className="display wiki-card-title">{page.title}</h2>
                <p className="wiki-card-summary">{truncate(page.summary || "No summary yet.", 180)}</p>
                <div className="wiki-card-foot">
                  <span>{page.mentionCount} mentions</span>
                  <span>seen {relative(page.lastSeen)}</span>
                  <ArrowUpRight size={14} strokeWidth={1.5} />
                </div>
              </Bezel>
            </Link>
          ))}
        </div>
      ) : (
        <Bezel coreClassName="wiki-empty">
          <EmptyState
            icon={<Network size={24} strokeWidth={1.3} />}
            title={query ? "No pages match that." : "The wiki is empty."}
            body={
              query
                ? "Try a name, a project, or a domain."
                : settings.data?.llm.configured
                  ? "Capture a few hours, then build."
                  : "Connect a model to extract entities."
            }
            action={
              <Button variant="outline" size="sm" onClick={() => (window.location.href = "/settings#model")}>
                model settings
              </Button>
            }
          />
        </Bezel>
      )}
    </div>
  );
}

function typeTone(type: string): "accent" | "sage" | "gold" | "sky" | "rose" | "neutral" {
  if (type === "person") return "accent";
  if (type === "project") return "sage";
  if (type === "tool") return "sky";
  if (type === "org") return "gold";
  if (type === "topic") return "rose";
  return "neutral";
}
