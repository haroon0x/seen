import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, CalendarDays, FileText, Link2, Network, Sparkles } from "lucide-react";
import type { WikiFact, WikiPage } from "@shared/types";
import { useApi } from "../lib/hooks";
import { dateShort, relative, truncate } from "../lib/format";
import { useUi, type OpenFrameOptions } from "../components/UiProvider";
import { Markdown } from "../components/Markdown";
import { Badge, Bezel, Button, EmptyState, PageHeader, Skeleton } from "../components/primitives";

export function WikiPageView() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { openFrame } = useUi();
  const { data, loading, error } = useApi<WikiPage>(
    slug ? `/api/wiki/page?slug=${encodeURIComponent(slug)}` : null,
    [slug],
  );

  if (loading && !data) return <WikiPageSkeleton />;
  if (error || !data) {
    return (
      <EmptyState
        title="That page isn't here."
        body={error?.message ?? "It may have been rebuilt or renamed."}
        action={
          <Button variant="outline" size="sm" onClick={() => navigate("/wiki")}>
            back to wiki
          </Button>
        }
      />
    );
  }

  const currentFacts = data.facts.filter((fact) => !fact.invalidAt);
  const oldFacts = data.facts.filter((fact) => fact.invalidAt);

  return (
    <div className="page wiki-detail-page">
      <button type="button" className="back-link" onClick={() => navigate("/wiki")}>
        <ArrowLeft size={14} strokeWidth={1.6} /> wiki
      </button>

      <header className="entity-head">
        <div className="entity-head-main">
          <div className="entity-head-meta">
            <span className={`entity-glyph large type-${data.type}`}>{data.title.slice(0, 1).toUpperCase()}</span>
            <div>
              <div className="eyebrow">{data.type}</div>
              <h1 className="display entity-title">{data.title}</h1>
              <div className="entity-sub">
                {data.mentionCount} mentions · last seen {relative(data.lastSeen)} · {data.aliases.length} aliases
              </div>
            </div>
          </div>
          {data.aliases.length ? (
            <div className="alias-row">
              {data.aliases.map((alias) => (
                <Badge key={alias} tone="muted">
                  {alias}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
        <div className="entity-head-side">
          <Badge tone="sage">
            <Network size={11} strokeWidth={1.6} /> {data.type}
          </Badge>
          {data.modelUsed ? <Badge tone="muted">{data.modelUsed}</Badge> : null}
        </div>
      </header>

      <div className="entity-layout">
        <div className="entity-main">
          <Bezel coreClassName="entity-summary">
            <span className="eyebrow">summary</span>
            <p>{data.summary || "No summary yet."}</p>
          </Bezel>

          <Bezel coreClassName="entity-body">
            {data.body ? <Markdown text={data.body} /> : <p className="muted">No body yet.</p>}
          </Bezel>

          {data.frameIds.length ? (
            <Bezel coreClassName="citations">
              <div className="citations-head">
                <span className="eyebrow">citations</span>
                <span className="muted small">{data.frameIds.length} source frames</span>
              </div>
              <div className="citation-grid">
                {data.frameIds.slice(0, 12).map((id) => (
                  <button key={id} type="button" className="citation" onClick={() => openFrame(id)}>
                    <FileText size={13} strokeWidth={1.5} />
                    <span>{id.slice(-8)}</span>
                    <ArrowUpRight size={12} strokeWidth={1.5} />
                  </button>
                ))}
              </div>
              <p className="citations-note">
                Synthesized index. Open frames before trusting a quote or number.
              </p>
            </Bezel>
          ) : null}
        </div>

        <aside className="entity-side">
          <Bezel coreClassName="facts-card">
            <div className="card-top">
              <span className="eyebrow">dated facts</span>
              <span className="muted small">{currentFacts.length} current</span>
            </div>
            {currentFacts.length ? (
              <ul className="fact-list">
                {currentFacts.map((fact) => (
                  <FactRow key={fact.factId} fact={fact} onOpenFrame={openFrame} />
                ))}
              </ul>
            ) : (
              <p className="muted small">No facts extracted yet.</p>
            )}
          </Bezel>

          {data.links.length ? (
            <Bezel coreClassName="links-card">
              <div className="card-top">
                <span className="eyebrow">related</span>
                <Link2 size={13} strokeWidth={1.5} className="muted" />
              </div>
              <div className="chip-wrap">
                {data.links.map((link) => (
                  <Link key={link} to={`/wiki/${encodeURIComponent(link)}`} className="entity-chip">
                    {link.replaceAll("-", " ")}
                    <ArrowUpRight size={11} strokeWidth={1.5} />
                  </Link>
                ))}
              </div>
            </Bezel>
          ) : null}

          {oldFacts.length ? (
            <Bezel coreClassName="facts-card is-history">
              <div className="card-top">
                <span className="eyebrow">superseded</span>
                <span className="muted small">{oldFacts.length}</span>
              </div>
              <ul className="fact-list">
                {oldFacts.map((fact) => (
                  <FactRow key={fact.factId} fact={fact} onOpenFrame={openFrame} muted />
                ))}
              </ul>
            </Bezel>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

function FactRow({
  fact,
  onOpenFrame,
  muted,
}: {
  fact: WikiFact;
  onOpenFrame: (id: string, options?: OpenFrameOptions) => void;
  muted?: boolean;
}) {
  return (
    <li className={muted ? "fact is-muted" : "fact"}>
      <span className="fact-mark" />
      <div className="fact-copy">
        <p>{fact.fact}</p>
        <div className="fact-meta">
          {fact.asOf ? (
            <span>
              <CalendarDays size={11} strokeWidth={1.5} /> {fact.asOf}
            </span>
          ) : null}
          <span>{muted && fact.invalidAt ? `invalid ${dateShort(fact.invalidAt)}` : `confirmed ${relative(fact.lastConfirmedAt)}`}</span>
          {fact.sourceFrameId ? (
            <button type="button" onClick={() => onOpenFrame(fact.sourceFrameId!, { highlightText: fact.fact })}>
              source
            </button>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function WikiPageSkeleton() {
  return (
    <div className="page wiki-detail-page">
      <Skeleton className="sk-back" />
      <Skeleton className="sk-entity-title" />
      <div className="entity-layout">
        <div className="entity-main">
          <Skeleton className="sk-card" />
          <Skeleton className="sk-card tall" />
        </div>
        <div className="entity-side">
          <Skeleton className="sk-card" />
        </div>
      </div>
    </div>
  );
}
