import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Circle,
  Clock3,
  Compass,
  Database,
  PauseCircle,
  Sparkles,
  X,
} from "lucide-react";
import type { Chronicle, Loop, PublicSettings, TodayData } from "@shared/types";
import { api } from "../lib/api";
import { useApi } from "../lib/hooks";
import { clock, dateLong, duration, greeting, hourLabel, relative, truncate } from "../lib/format";
import { useUi } from "../components/UiProvider";
import { AppIcon } from "../components/AppIcon";
import { Bezel, Badge, Button, EmptyState, IconButton, PageHeader, Skeleton, Stat } from "../components/primitives";
import { Sparkbars } from "../components/Sparkbars";
import { Markdown } from "../components/Markdown";
import { TrustBadge } from "../components/TrustBadge";
import { SeenMark } from "../components/SeenMark";

export function Today() {
  const { data, loading, error, reload, setData } = useApi<TodayData>("/api/today", [], 30000);
  const settings = useApi<PublicSettings>("/api/settings");
  const navigate = useNavigate();
  const { openFrame, toast } = useUi();
  const [question, setQuestion] = useState("");
  const [writing, setWriting] = useState(false);
  const [copied, setCopied] = useState(false);

  if (loading && !data) return <TodaySkeleton />;
  if (error && !data) {
    return (
      <EmptyState
        title="Seen can't read its memory"
        body={error.message}
        action={<Button onClick={reload}>try again</Button>}
      />
    );
  }
  if (!data) return null;

  const ask = (event: FormEvent) => {
    event.preventDefault();
    const q = question.trim();
    navigate(q ? `/ask?q=${encodeURIComponent(q)}` : "/ask");
  };

  const closeLoop = async (loop: Loop) => {
    try {
      await api(`/api/loops/${encodeURIComponent(loop.loopId)}/close`, {
        method: "POST",
        body: JSON.stringify({ status: "done" }),
      });
      setData({ ...data, loops: data.loops.filter((item) => item.loopId !== loop.loopId) });
      toast("closed. one less thing.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "could not close it", "error");
    }
  };

  const writeDay = async () => {
    setWriting(true);
    try {
      const chronicle = await api<Chronicle>("/api/chronicle/generate", {
        method: "POST",
        body: JSON.stringify({ level: "day", period: data.date, force: true }),
      });
      setData({ ...data, dayChronicle: chronicle });
      toast("day written", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "could not write the day", "error");
    } finally {
      setWriting(false);
    }
  };

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText("seen capture");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast("could not copy", "error");
    }
  };

  const bars = data.timeline.map((hour) => hour.seconds);
  const barLabels = data.timeline.map((hour) => `${hourLabel(hour.hour)} · ${duration(hour.seconds)}`);
  const live = data.capture.lastFrameAt != null && data.now - data.capture.lastFrameAt < 120;
  const modelReady = settings.data?.llm.configured ?? false;

  return (
    <div className="page today-page">
      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow hero-eyebrow">
            <span className={live ? "live-dot" : "live-dot is-idle"} />
            {dateLong(data.now)}
            {data.capture.paused ? <span className="hero-paused">capture paused</span> : null}
          </div>
          <h1 className="display hero-title">
            {greeting(data.name).split(",")[0]}
            {data.name ? (
              <>
                ,<br />
                <em>{data.name}</em>
              </>
            ) : (
              "."
            )}
          </h1>
          <p className="hero-sub">
            {data.current ? (
              <>
                You were last in <strong>{data.current.app}</strong>
                {data.current.windowTitle ? <> · {truncate(data.current.windowTitle, 68)}</> : null}
              </>
            ) : (
              <>
                Nothing captured yet.{" "}
                <Link to="/settings#capture" className="text-link">
                  Start the capture agent
                </Link>
                .
              </>
            )}
          </p>
        </div>

        <form className="ask-bar" onSubmit={ask}>
          <Sparkles size={17} strokeWidth={1.4} className="ask-bar-icon" />
          <input
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="Ask about your day, a person, a project…"
            aria-label="Ask Seen"
          />
          <button type="submit" className="ask-bar-submit" aria-label="Ask">
            <ArrowRight size={17} strokeWidth={1.6} />
          </button>
        </form>
      </section>

      {data.stats.frames === 0 ? (
        <Bezel coreClassName="first-run-card">
          <span className="eyebrow">first run</span>
          <img src="/mascot-head.png" alt="" width={56} height={56} style={{ borderRadius: 16, background: "#fbf8f2", padding: 4 }} />
          <h2 className="first-run-title">Set up Seen in three steps</h2>
          <ol className="first-run-steps">
            <li>
              <strong>Start the capture agent.</strong>
              <div className="command-box first-run-command">
                <code>seen capture</code>
                <button type="button" onClick={() => void copyCommand()}>
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
              <p className="muted small">
                On Windows, start the Windows agent instead (<code>agent/windows/install.ps1</code>).{" "}
                <Link to="/settings#capture" className="text-link">
                  Capture settings
                </Link>
              </p>
            </li>
            <li>
              <strong>Optional: connect a model.</strong>{" "}
              <span className="muted small">
                Local recall works without one. Add a model when you want reasoning over your moments.{" "}
              </span>
              <Link to="/settings#model" className="text-link">
                model settings
              </Link>
            </li>
            <li>
              <strong>Ask your first question</strong>{" "}
              <span className="muted small">after the first frame lands. Come back here and ask what you were doing.</span>
            </li>
          </ol>
        </Bezel>
      ) : null}

      <div className="bento">
        <Bezel className="bento-focus" coreClassName="focus-card">
          <div className="card-top">
            <span className="eyebrow">today's attention</span>
            <Badge tone="accent">{data.focus.topProject ?? "unclassified"}</Badge>
          </div>
          <div className="focus-main">
            <div className="focus-time display">{duration(data.focus.seconds)}</div>
            <div className="focus-caption">
              tracked screen time
              <span>·</span>
              {data.focus.switches} context switches
            </div>
          </div>
          <Sparkbars values={bars.length ? bars : [0, 0, 0, 0]} labels={barLabels} accentIndex={data.timeline.length - 1} height={72} />
          <div className="focus-foot">
            <Stat value={data.focus.topApp ?? "—"} label="top app" />
            <Stat value={data.focus.topDomain ?? "—"} label="top site" />
            <Stat value={data.stats.framesToday} label="moments" />
          </div>
        </Bezel>

        <Bezel className="bento-now" coreClassName="now-card">
          <div className="card-top">
            <span className="eyebrow">right now</span>
            <span className={`live-pill ${live ? "is-live" : "is-idle"}`}>
              <span />
              {live ? "live" : data.capture.paused ? "paused" : "idle"}
            </span>
          </div>
          {data.current ? (
            <>
              <div className="now-head">
                <AppIcon app={data.current.app} size={44} />
                <div className="now-head-copy">
                  <strong>{data.current.windowTitle || data.current.app}</strong>
                  <span>
                    {data.current.app}
                    {data.current.domain ? ` · ${data.current.domain}` : ""}
                  </span>
                </div>
              </div>
              <p className="now-excerpt">{truncate(data.current.content, 300)}</p>
              {data.current.focusedName || data.current.focusedRole ? (
                <div className="now-focus">
                  <span className="eyebrow">focus</span>
                  <strong>{data.current.focusedName || "unnamed control"}</strong>
                  {data.current.focusedRole ? <em>{data.current.focusedRole}</em> : null}
                  {data.current.sightingCount > 1 ? <em>{data.current.sightingCount} sightings</em> : null}
                </div>
              ) : null}
              <div className="now-foot">
                <span className="muted small">last seen {relative(data.current.lastSeenAt, data.now)}</span>
                <Button variant="ghost" size="sm" trailing={<ArrowUpRight size={14} strokeWidth={1.6} />} onClick={() => openFrame(data.current!.frameId)}>
                  open moment
                </Button>
              </div>
            </>
          ) : (
            <EmptyState
              icon={<Compass size={22} strokeWidth={1.3} />}
              title="Waiting for a frame"
              action={
                <Button variant="outline" size="sm" onClick={() => navigate("/settings#capture")}>
                  capture setup
                </Button>
              }
            />
          )}
        </Bezel>

        <Bezel className="bento-loops" coreClassName="loops-card">
          <div className="card-top">
            <span className="eyebrow">still open</span>
            <span className="muted small">{data.loops.length ? `${data.loops.length} loops` : "clear"}</span>
          </div>
          {data.loops.length ? (
            <ul className="loop-list">
              {data.loops.map((loop) => (
                <li key={loop.loopId} className="loop-row">
                  <span className="loop-mark">
                    <Circle size={9} strokeWidth={2} />
                  </span>
                  <div className="loop-copy">
                    <span>{loop.title}</span>
                    <em>{loop.detail ? truncate(loop.detail, 90) : loop.dueAt ? `due ${clock(loop.dueAt)}` : "from your activity"}</em>
                  </div>
                  <IconButton label="Close loop" onClick={() => closeLoop(loop)}>
                    <Check size={14} strokeWidth={1.7} />
                  </IconButton>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="Nothing hanging." className="empty-tight" />
          )}
        </Bezel>

        <Bezel className="bento-chronicle" coreClassName="chronicle-card">
          <div className="card-top">
            <span className="eyebrow">the day, written</span>
            <div className="card-top-actions">
              {data.dayChronicle?.modelUsed ? <Badge tone="muted">{data.dayChronicle.modelUsed}</Badge> : null}
              <Button variant="ghost" size="sm" onClick={writeDay} loading={writing}>
                {data.dayChronicle ? "rewrite" : "write it"}
              </Button>
            </div>
          </div>
          {data.dayChronicle ? (
            <Markdown text={data.dayChronicle.summaryText} />
          ) : (
            <div className="chronicle-empty">
              <SeenMark size={30} className="chronicle-empty-mark" />
              <div>
                <strong>No day summary yet.</strong>
              </div>
              <Button variant="outline" size="sm" onClick={() => navigate("/settings#model")}>
                {modelReady ? "model settings" : "connect a model"}
              </Button>
            </div>
          )}
        </Bezel>

        <div className="bento-stack">
          <Bezel className="bento-memory" coreClassName="memory-card">
            <div className="card-top">
              <span className="eyebrow">memory</span>
              <Database size={15} strokeWidth={1.4} className="muted" />
            </div>
            <div className="memory-grid">
              <Stat value={data.stats.frames.toLocaleString()} label="moments" />
              <Stat value={data.stats.wikiPages} label="entities" />
              <Stat value={data.stats.chronicles} label="summaries" />
              <Stat value={data.stats.wikiFacts} label="facts" />
            </div>
            <div className="memory-foot">
              <span className="muted small">last frame {relative(data.capture.lastFrameAt, data.now)}</span>
              <Link to="/timeline" className="text-link">
                timeline <ArrowRight size={13} strokeWidth={1.6} />
              </Link>
            </div>
          </Bezel>

          <Bezel className="bento-people" coreClassName="people-card">
            <div className="card-top">
              <span className="eyebrow">people & projects</span>
              <Link to="/wiki" className="text-link">
                wiki <ArrowRight size={13} strokeWidth={1.6} />
              </Link>
            </div>
            {data.wikiHighlights.length ? (
              <div className="people-list">
                {data.wikiHighlights.slice(0, 5).map((page) => (
                  <Link key={page.slug} to={`/wiki/${encodeURIComponent(page.slug)}`} className="person-row">
                    <span className={`entity-glyph tone-${page.type}`}>{page.title.slice(0, 1).toUpperCase()}</span>
                    <span className="person-copy">
                      <strong>{page.title}</strong>
                      <em>{page.type} · {page.mentionCount} mentions</em>
                    </span>
                    <ArrowUpRight size={13} strokeWidth={1.5} className="muted" />
                  </Link>
                ))}
              </div>
            ) : (
              <EmptyState title="No entities yet." className="empty-tight" />
            )}
          </Bezel>
        </div>

        <Bezel className="bento-recent" coreClassName="recent-card">
          <div className="card-top">
            <span className="eyebrow">recent moments</span>
            <Link to="/timeline" className="text-link">
              all <ArrowRight size={13} strokeWidth={1.6} />
            </Link>
          </div>
          {data.recent.length ? (
            <div className="moment-strip">
              {data.recent.slice(0, 8).map((moment) => (
                <button key={moment.eventId} type="button" className="moment" onClick={() => openFrame(moment.frameId)}>
                  <div className="moment-top">
                    <AppIcon app={moment.app} size={26} />
                    <span className="moment-time">{clock(moment.startedAt)}</span>
                  </div>
                  <strong>{moment.windowTitle || moment.app}</strong>
                  <span className="moment-excerpt">{truncate(moment.contentExcerpt, 120)}</span>
                  <TrustBadge trust={moment.trust} />
                </button>
              ))}
            </div>
          ) : (
            <EmptyState title="No moments yet." className="empty-tight" />
          )}
        </Bezel>
      </div>

      {data.capture.paused ? (
        <div className="paused-banner">
          <PauseCircle size={16} strokeWidth={1.5} />
          Capture paused. Seen can't see anything.
          <Link to="/settings#capture">resume</Link>
        </div>
      ) : null}
    </div>
  );
}

function TodaySkeleton() {
  return (
    <div className="page today-page">
      <div className="hero">
        <div className="hero-copy">
          <Skeleton className="sk-eyebrow" />
          <Skeleton className="sk-hero" />
          <Skeleton className="sk-sub" />
        </div>
      </div>
      <div className="bento">
        <Skeleton className="sk-card span-7" />
        <Skeleton className="sk-card span-5" />
        <Skeleton className="sk-card span-4" />
        <Skeleton className="sk-card span-8" />
      </div>
    </div>
  );
}
