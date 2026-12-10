import clsx from 'clsx';

/**
 * The 2/8 mark. Two eights make one phrase; the slash is the only place the
 * mark uses the accent colour.
 */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 44 28" role="img" aria-label="Two-Eight" className={clsx('h-7 w-11', className)}>
      <text
        x="1"
        y="22"
        fontFamily="'JetBrains Mono Variable', ui-monospace, monospace"
        fontWeight="800"
        fontSize="24"
        letterSpacing="-1.5"
        fill="currentColor"
      >
        2
      </text>
      <path d="M26.5 2.5 17.5 25.5" stroke="var(--te-accent-text)" strokeWidth="3.2" strokeLinecap="square" />
      <text
        x="28"
        y="22"
        fontFamily="'JetBrains Mono Variable', ui-monospace, monospace"
        fontWeight="800"
        fontSize="24"
        letterSpacing="-1.5"
        fill="currentColor"
      >
        8
      </text>
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-2.5', className)}>
      <Mark />
      <span className="text-[15px] font-semibold tracking-tight">Two-Eight</span>
    </span>
  );
}
