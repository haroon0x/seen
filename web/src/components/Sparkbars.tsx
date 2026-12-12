import { cx } from "./primitives";

export function Sparkbars({
  values,
  labels,
  height = 48,
  accentIndex,
  className,
}: {
  values: number[];
  labels?: string[];
  height?: number;
  accentIndex?: number;
  className?: string;
}) {
  const max = Math.max(1, ...values);
  return (
    <div className={cx("sparkbars", className)} style={{ height }} aria-hidden="true">
      {values.map((value, index) => {
        const pct = Math.max(4, Math.round((value / max) * 100));
        return (
          <div key={index} className="sparkbar-slot" title={labels?.[index]}>
            <div
              className={cx("sparkbar", index === accentIndex && "is-accent")}
              style={{ height: `${pct}%` }}
            />
          </div>
        );
      })}
    </div>
  );
}

export function PulseRing({ className }: { className?: string }) {
  return (
    <span className={cx("pulse-ring", className)} aria-hidden="true">
      <span />
    </span>
  );
}
