import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowUpRight, Clock3, FileText, Network, Search as SearchIcon, SlidersHorizontal } from "lucide-react";
import type { SearchResponse, FrameHit } from "@shared/types";
import { useApi, useDebounced } from "../lib/hooks";
import { dateShort, clock, truncate, duration } from "../lib/format";
import { useUi } from "../components/UiProvider";
import { AppIcon } from "../components/AppIcon";
import { TrustBadge } from "../components/TrustBadge";
import { Badge, Bezel, Button, EmptyState, PageHeader, Segmented, Skeleton, cx } from "../components/primitives";

export function SearchPage() {
  const [params] = useSearchParams();
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [sort, setSort] = useState<"relevance" | "recent">("relevance");
  const [app, setApp] = useState("");
  const [domain, setDomain] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const debounced = useDebounced(query, 220);
  const debouncedApp = useDebounced(app, 350);
  const debouncedDomain = useDebounced(domain, 350);
  const { openFrame } = useUi();
  const navigate = useNavigate();

  const qs = useMemo(() => {
    const search = new URLSearchParams();
    search.set("q", debounced.trim());
    search.set("limit", "40");
    search.set("sort", sort);
    if (debouncedApp.trim()) search.set("app", debouncedApp.trim());
    if (debouncedDomain.trim()) search.set("domain", debouncedDomain.trim());
    return search.toString();
  }, [debounced, sort, debouncedApp, debouncedDomain]);

  const { data, loading, error } = useApi<SearchResponse>(`/api/search?${qs}`);
  const hits = data?.hits ?? [];
  const frames = hits.filter((hit) => hit.kind === "frame");
  const chronicles = hits.filter((hit) => hit.kind === "chronicle");

  return (
    <div className="page search-page">
      <PageHeader
        eyebrow={
          <span className="inline-eyebrow">
            <SearchIcon size={12} strokeWidth={1.6} /> everything Seen has seen
          </span>
        }
        title="Search"
        subtitle="Indexes navigate. Moments are verbatim."
      />

      <div className="search-hero">
        <div className="search-field">
          <SearchIcon size={20} strokeWidth={1.4} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search a word, a thread, a project, a domain…"
            autoFocus
            spellCheck={false}
            aria-label="Search memory"
          />
          {loading ? <span className="search-loading" /> : null}
        </div>
        <div className="search-controls">
          <Segmented
            value={sort}
            options={[
              { value: "relevance", label: "relevance" },
              { value: "recent", label: "recent" },
            ]}
            onChange={setSort}
          />
          <Button
            variant={filtersOpen ? "soft" : "ghost"}
            size="sm"
            icon={<SlidersHorizontal size={14} strokeWidth={1.5} />}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            filters
          </Button>
        </div>
      </div>

      {filtersOpen ? (
        <div className="filter-row">
          <label className="filter-field">
            <span>app</span>
            <input value={app} onChange={(event) => setApp(event.target.value)} placeholder="Cursor, Brave, Slack…" />
          </label>
          <label className="filter-field">
            <span>domain</span>
            <input value={domain} onChange={(event) => setDomain(event.target.value)} placeholder="github.com" />
          </label>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setApp("");
              setDomain("");
            }}
          >
            clear
          </Button>
        </div>
      ) : null}

      {!debounced.trim() ? (
        <Bezel coreClassName="search-prompt">
          <EmptyState icon={<img src="/mascot-head.png" alt="" width={40} height={40} style={{ borderRadius: 12, background: "#fbf8f2", padding: 3 }} />} title="What do you half-remember?" />
          <div className="search-suggestions">
            {["pricing", "auth", "standup", "invoice", "design review"].map((term) => (
              <button key={term} type="button" onClick={() => setQuery(term)}>
                {term}
              </button>
            ))}
          </div>
        </Bezel>
      ) : error ? (
        <EmptyState title="Search failed" body={error.message} />
      ) : (
        <>
          <div className="search-meta">
            <span>
              {loading ? "searching…" : `${frames.length} moments · ${data?.wiki.length ?? 0} pages · ${chronicles.length} summaries`}
            </span>
            {data ? <span className="muted small">{data.tookMs}ms</span> : null}
          </div>

          {loading && !data ? (
            <div className="search-results">
              {[1, 2, 3, 4, 5].map((key) => (
                <Skeleton key={key} className="sk-result" />
              ))}
            </div>
          ) : frames.length || chronicles.length || data?.wiki.length ? (
            <div className="search-layout">
              <div className="search-results">
                {frames.length ? (
                  <section>
                    <div className="result-section-head">
                      <span className="eyebrow">moments</span>
                      <span className="muted small">{frames.length}</span>
                    </div>
                    {frames.map((hit) => (
                      <ResultRow key={hit.frameId} hit={hit} query={debounced} onOpen={() => openFrame(hit.frameId)} />
                    ))}
                  </section>
                ) : null}

                {chronicles.length ? (
                  <section>
                    <div className="result-section-head">
                      <span className="eyebrow">summaries</span>
                      <span className="muted small">{chronicles.length}</span>
                    </div>
                    {chronicles.map((hit) => (
                      <button key={hit.frameId} type="button" className="result-row chronicle-result" onClick={() => navigate("/timeline")}>
                        <span className="result-icon">
                          <Clock3 size={16} strokeWidth={1.4} />
                        </span>
                        <span className="result-copy">
                          <strong>{hit.windowTitle}</strong>
                          <em>
                            <Highlight text={hit.excerpt} query={debounced} />
                          </em>
                        </span>
                        <span className="result-side">{clock(hit.lastSeenAt)}</span>
                      </button>
                    ))}
                  </section>
                ) : null}
              </div>

              {data?.wiki.length ? (
                <aside className="search-side">
                  <div className="result-section-head">
                    <span className="eyebrow">wiki</span>
                    <Link to="/wiki" className="text-link">
                      all <ArrowUpRight size={12} strokeWidth={1.5} />
                    </Link>
                  </div>
                  {data.wiki.map((page) => (
                    <Link key={page.slug} to={`/wiki/${encodeURIComponent(page.slug)}`} className="wiki-side-card">
                      <span className={`entity-glyph type-${page.type}`}>{page.title.slice(0, 1).toUpperCase()}</span>
                      <span>
                        <strong>{page.title}</strong>
                        <em>
                          <Highlight text={truncate(page.summary, 130)} query={debounced} />
                        </em>
                        <Badge tone="muted">{page.type}</Badge>
                      </span>
                    </Link>
                  ))}
                </aside>
              ) : null}
            </div>
          ) : (
            <EmptyState
              icon={<FileText size={24} strokeWidth={1.3} />}
              title="No matches."
              body="Try fewer words or a different app."
            />
          )}
        </>
      )}
    </div>
  );
}

function ResultRow({ hit, query, onOpen }: { hit: FrameHit; query: string; onOpen: () => void }) {
  return (
    <button type="button" className={cx("result-row")} onClick={onOpen}>
      <span className="result-app">
        <AppIcon app={hit.app} size={34} />
      </span>
      <span className="result-copy">
        <span className="result-title">
          <strong>{hit.windowTitle || hit.app}</strong>
          <TrustBadge trust={hit.trust} />
        </span>
        <em>
          <Highlight text={hit.excerpt} query={query} />
        </em>
        <span className="result-meta">
          {hit.app}
          {hit.domain ? ` · ${hit.domain}` : ""} · {dateShort(hit.capturedAt)}
        </span>
      </span>
      <span className="result-side">
        {clock(hit.lastSeenAt)}
        <em>{duration(hit.lastSeenAt - hit.capturedAt)}</em>
      </span>
    </button>
  );
}

function Highlight({ text, query }: { text: string; query: string }) {
  const terms = query
    .trim()
    .split(/\s+/)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .filter((term) => term.length > 1);
  if (!terms.length) return <>{text}</>;
  const pattern = new RegExp(`(${terms.join("|")})`, "gi");
  const lowered = new Set(terms.map((term) => term.toLowerCase()));
  return (
    <>
      {text.split(pattern).map((part, index) =>
        lowered.has(part.toLowerCase()) ? <mark key={index}>{part}</mark> : <span key={index}>{part}</span>,
      )}
    </>
  );
}
