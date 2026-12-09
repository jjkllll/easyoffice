/** Settings entry: a gear, shared by the Home bottom-left button and the settings dialog. */
export function GearIcon({ className, size = 16 }: { className?: string; size?: number }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3.1" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M19.4 13.5a7.6 7.6 0 0 0 0-3l1.9-1.4-1.9-3.3-2.2.9a7.7 7.7 0 0 0-2.6-1.5L14.2 2h-3.9l-.4 2.2a7.7 7.7 0 0 0-2.6 1.5l-2.2-.9L3.2 8.1l1.9 1.4a7.6 7.6 0 0 0 0 3l-1.9 1.4 1.9 3.3 2.2-.9a7.7 7.7 0 0 0 2.6 1.5l.4 2.2h3.9l.4-2.2a7.7 7.7 0 0 0 2.6-1.5l2.2.9 1.9-3.3-2.1-1.4Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  )
}
