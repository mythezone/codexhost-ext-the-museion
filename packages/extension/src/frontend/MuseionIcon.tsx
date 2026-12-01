export function MuseionIcon({ size = 28 }: { size?: number }) {
  return (
    <svg
      className="museion-icon"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M10 22 32 10 54 22H10Z"
        fill="var(--sky, #baddff)"
        stroke="var(--icon-ink, #132950)"
        strokeWidth="3.2"
        strokeLinejoin="round"
      />
      <rect
        x="15"
        y="26"
        width="34"
        height="26"
        rx="4"
        fill="var(--icon-paper, #fff)"
        stroke="var(--icon-ink, #132950)"
        strokeWidth="3.2"
      />
      <path
        d="M23 34h18M23 41h13"
        stroke="var(--icon-ink, #132950)"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <circle
        cx="46"
        cy="43"
        r="7"
        fill="var(--sun, #ffce43)"
        stroke="var(--icon-ink, #132950)"
        strokeWidth="3"
      />
      <path
        d="M8 55h48"
        stroke="var(--icon-ink, #132950)"
        strokeWidth="3.4"
        strokeLinecap="round"
      />
    </svg>
  );
}
