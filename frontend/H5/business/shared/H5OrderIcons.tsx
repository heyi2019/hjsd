export function H5GameAccountIcon() {
  return <svg aria-hidden width="1.1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <path d="M8 5h8c3 0 4 2 5 6l1 5c.6 3.5-2.5 5-4.7 2.4L15 16H9l-2.3 2.4C4.5 21 1.4 19.5 2 16l1-5c1-4 2-6 5-6Z" />
    <path d="M6 10.5h4m-2-2v4m7-1h.1M18 9h.1" />
  </svg>;
}

export function H5DeliveryIcon() {
  return <svg aria-hidden viewBox="0 0 24 24" width="1.1em" height="1.1em" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" fill="none">
    <path d="m12 2 9 5v10l-9 5-9-5V7l9-5Zm0 10 9-5M12 22V12L3 7m4.5-2.5 9 5" />
  </svg>;
}

export function H5OrderProofIcon() {
  return <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2.5" y="3" width="19" height="18" rx="2.3" />
    <circle cx="15.5" cy="8.5" r="1.5" />
    <path d="M3 17l6-6 6 6m-1-1 3-3 4 4" />
  </svg>;
}

export function H5SaleCartIcon() {
  return <svg aria-hidden width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 3h2.5l2.8 12.1a1 1 0 0 0 1 .8h10.2a1 1 0 0 0 1-.8L22 6H5.3" />
    <circle cx="9" cy="20" r="1.1" />
    <circle cx="18" cy="20" r="1.1" />
  </svg>;
}

export function H5PlanCalendarIcon({ size = 20 }: { size?: number }) {
  return <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
    <rect x="3" y="5" width="18" height="16" rx="2.5" />
    <path d="M7.5 3v4m9-4v4M3 10h18M8 14h.2M12 14h.2M16 14h.2M8 17.5h.2M12 17.5h.2" />
  </svg>;
}
