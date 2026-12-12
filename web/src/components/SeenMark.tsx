export function SeenMark({ size = 28, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M11 38.5c7.5-12.5 21.3-17.6 32.1-12.2 5.2 2.6 8.4 7.6 7.6 12.7-.8 5.3-5.1 9.7-11.5 11.4-9.1 2.5-20.4-1.4-28.2-11.9Z"
        fill="currentColor"
      />
      <path
        d="M43.8 26.9c4.1-3.6 7.6-4.5 10.7-4.1-.7 3.5-3.7 7.2-8.4 9.7l-2.3-5.6Z"
        fill="currentColor"
        opacity=".72"
      />
      <circle cx="34.4" cy="32.2" r="2.35" fill="var(--mark-eye, #f4efe6)" />
      <path
        d="M17.6 19.4c4.9.2 9.2 1.9 13.1 5.1"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        opacity=".55"
      />
    </svg>
  );
}

export function SeenWordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="wordmark">
      <SeenMark size={compact ? 24 : 28} className="wordmark-mark" />
      {!compact ? <span className="wordmark-text">seen</span> : null}
    </span>
  );
}
