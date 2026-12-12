import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, CalendarDays, ChevronDown, Clock3, FileText, Sparkles } from "lucide-react";
import type { Chronicle, Frame, TimelineHour } from "@shared/types";
import { api } from "../lib/api";
import { useApi } from "../lib/hooks";
import { appTone, clock, dateLong, dayTitle, duration, hourLabel, hourRange, relative, shiftDate, todayKey, truncate } from "../lib/format";
import { useUi } from "../components/UiProvider";
import { AppIcon } from "../components/AppIcon";
import { Markdown } from "../components/Markdown";
import { Badge, Bezel, Button, EmptyState, IconButton, PageHeader, Skeleton, Stat, cx } from "../components/primitives";
import { TrustBadge } from "../components/TrustBadge";

interface TimelineData {
  date: string;
  hours: TimelineHour[];
  totalSeconds: number;
  frameCount: number;
  apps: Array<{ app: string; seconds: number }>;
}

export function Timeline() {
  const [params, setParams] = useSearchParams();
  const date = params.get("date") ?? todayKey();
  const { data, loading, error } = useApi<TimelineData>(`/api/timeline?date=${encodeURIComponent(date)}`);
  const [openHour, setOpenHour] = useState<string | null>(null);
  const { openFrame, toast } = useUi();
  const [writing, setWriting] = useState(false);

  useEffect(() => {
    if (!data || openHour) return;
    const latest = data.hours[data.hours.length - 1];
    if (latest) setOpenHour(latest.hour);
  }, [data, openHour]);

  const go = (next: string) => {
    setOpenHour(null);
    setParams(next === todayKey() ? {} : { date: next }, { replace: true });
  };

  const writeDay = async () => {
    setWriting(true);
    try {
      await api<Chronicle>("/api/chronicle/generate", {
        method: "POST",
        body: JSON.stringify({ level: "day", period: date, force: true }),
      });
      toast("day summary written", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "could not write the day", "error");
    } finally {
      setWriting(false);
    }
  };

  const maxSeconds = Math.max(1, ...(data?.hours.map((hour) => hour.seconds) ?? [1]));

  return (
    <div className="page timeline-page">
      <PageHeader
        eyebrow={
          <span className="inline-eyebrow">
            <span className="live-dot is-idle" /> the time axis
          </span>
        }
        title={dayTitle(date)}
        subtitle={
          data
            ? `${duration(data.totalSeconds)} of screen time across ${data.frameCount} moments.`
            : "Every captured window, folded into hours."
        }
        actions={
          <div className="date-nav">
            <IconButton label="Previous day" onClick={() => go(shiftDate(date, -1))}>
              <ArrowLeft size={16} strokeWidth={1.6} />
            </IconButton>
            <button type="button" className="date-pill" onClick={() => go(todayKey())}>
              <CalendarDays size={14} strokeWidth={1.5} />
              {date === todayKey() ? "Today" : date}
            </button>
            <IconButton label="Next day" onClick={() => go(shiftDate(date, 1))} disabled={date >= todayKey()}>
              <ArrowRight size={16} strokeWidth={1.6} />
            </IconButton>
          </div>
        }
      />

      {loading && !data ? (
        <TimelineSkeleton />
      ) : error && !data ? (
        <EmptyState title="Could not read this day" body={error.message} />
      ) : !data?.hours.length ? (
        <Bezel coreClassName="timeline-empty">
          <EmptyState
            icon={<Clock3 size={24} strokeWidth={1.3} />}
            title="Nothing captured on this day."
            body="Start the capture agent to fill this day."
            action={
              <Button variant="outline" size="sm" onClick={() => setParams({})}>
                back to today
              </Button>
            }
          />
        </Bezel>
      ) : (
        <>
          <div className="timeline-summary">
            <div className="summary-stats">
              <Stat value={duration(data.totalSeconds)} label="tracked" />
              <Stat value={data.frameCount} label="moments" />
              <Stat value={data.hours.length} label="active hours" />
              <Stat value={data.apps[0]?.app ?? "—"} label="top app" />
            </div>
            <div className="day-heat" aria-hidden="true">
              {data.hours.map((hour) => (
                <span
                  key={hour.hour}
                  className="day-heat-bar"
                  style={{ height: `${Math.max(6, Math.round((hour.seconds / maxSeconds) * 100))}%` }}
                  title={`${hourLabel(hour.hour)} · ${duration(hour.seconds)}`}
                />
              ))}
            </div>
            <div className="summary-apps">
              {data.apps.slice(0, 6).map((app) => (
                <span key={app.app} className={cx("app-chip", `tone-${appTone(app.app)}`)}>
                  <AppIcon app={app.app} size={18} />
                  {app.app}
                  <em>{duration(app.seconds)}</em>
                </span>
              ))}
            </div>
          </div>

          <div className="hour-list">
            {data.hours.map((hour) => {
              const expanded = openHour === hour.hour;
              return (
                <article key={hour.hour} className={cx("hour-row", expanded && "is-open")}>
                  <button type="button" className="hour-head" aria-expanded={expanded} onClick={() => setOpenHour(expanded ? null : hour.hour)}>
                    <span className="hour-time">
                      <strong>{hourLabel(hour.hour)}</strong>
                      <em>{duration(hour.seconds)}</em>
                    </span>
                    <span className="hour-bar-wrap">
                      <span className="hour-bar" style={{ width: `${Math.max(3, (hour.seconds / maxSeconds) * 100)}%` }} />
                    </span>
                    <span className="hour-apps">
                      {hour.apps.slice(0, 3).map((app) => (
                        <span key={app} className="hour-app">
                          {app}
                        </span>
                      ))}
                      {hour.apps.length > 3 ? <span className="hour-app">+{hour.apps.length - 3}</span> : null}
                    </span>
                    <span className="hour-count">{hour.frameCount} moments</span>
                    {hour.chronicle ? <Badge tone="sage">summary</Badge> : null}
                    <ChevronDown size={15} strokeWidth={1.5} className={cx("hour-chevron", expanded && "is-open")} />
                  </button>
                  {expanded ? <HourDetail hour={hour} onOpenFrame={openFrame} /> : null}
                </article>
              );
            })}
          </div>

          <div className="timeline-foot">
            <span className="muted small">
              {date === todayKey() ? "The current hour is still being written." : dateLong(new Date(`${date}T12:00:00`).getTime() / 1000)}
            </span>
            <Button variant="soft" size="sm" icon={<Sparkles size={14} strokeWidth={1.5} />} onClick={writeDay} loading={writing}>
              write the day
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function HourDetail({ hour, onOpenFrame }: { hour: TimelineHour; onOpenFrame: (id: string) => void }) {
  const { data, loading } = useApi<{ chronicle: Chronicle | null; frames: Frame[] }>(
    `/api/hour?hour=${encodeURIComponent(hour.hour)}`,
    [hour.hour],
  );

  return (
    <div className="hour-detail">
      {hour.chronicle ? (
        <div className="hour-chronicle">
          <div className="hour-chronicle-head">
            <span className="eyebrow">what happened</span>
            <Badge tone="muted">{hour.chronicle.modelUsed ?? "summary"}</Badge>
          </div>
          <Markdown text={hour.chronicle.summaryText} />
        </div>
      ) : (
        <div className="hour-chronicle is-empty">
          <FileText size={15} strokeWidth={1.4} />
          No summary for this hour yet.
        </div>
      )}
      <div className="hour-moments">
        <div className="hour-moments-head">
          <span className="eyebrow">moments</span>
          <span className="muted small">{hour.frameCount} captured</span>
        </div>
        {loading ? (
          <Skeleton className="sk-row" />
        ) : data?.frames.length ? (
          data.frames
            .slice(0, 14)
            .map((frame) => <MomentRow key={frame.frameId} frame={frame} onOpen={onOpenFrame} />)
        ) : (
          <p className="muted small">No full frames in the index for this hour.</p>
        )}
      </div>
    </div>
  );
}

function MomentRow({ frame, onOpen }: { frame: Frame; onOpen: (id: string) => void }) {
  return (
    <button type="button" className="moment-row" onClick={() => onOpen(frame.frameId)}>
      <span className="moment-row-time">{clock(frame.lastSeenAt)}</span>
      <AppIcon app={frame.app} size={28} />
      <span className="moment-row-copy">
        <strong>{frame.windowTitle || frame.app}</strong>
        <em>{truncate(frame.content, 150)}</em>
      </span>
      <TrustBadge trust={frame.trust} />
    </button>
  );
}

function TimelineSkeleton() {
  return (
    <div className="timeline-skeleton">
      <Skeleton className="sk-summary" />
      {[1, 2, 3, 4].map((key) => (
        <Skeleton key={key} className="sk-hour" />
      ))}
    </div>
  );
}
