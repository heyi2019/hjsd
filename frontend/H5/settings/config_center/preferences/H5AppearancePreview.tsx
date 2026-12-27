import { useId } from "react";
import type { ThemeMode } from "@/shared/state/theme";

export function H5ThemeIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
      <path strokeWidth="1.8" d="M12.2 2C6.55 2 2 6.28 2 11.9 2 17.1 6.25 22 11.77 22c1.79 0 2.5-1.7 1.73-3.06-1.34-2.34-.22-3.83 2.34-3.83h1.81C20.29 15.11 22 13.6 22 11.1 22 6.04 17.93 2 12.2 2Z" />
      <g strokeWidth="1.3" fill="#b6deff">
        <circle cx="6.1" cy="12.5" r="1.14" /><circle cx="8.45" cy="8" r="1.14" />
        <circle cx="13.1" cy="6.3" r="1.14" /><circle cx="17.3" cy="9.3" r="1.14" />
      </g>
    </svg>
  );
}

export function H5GlassIcon() {
  const gradient = useId();
  const rim = "m1.4 11.3 2.2-1.1 7.6 3.6q.8.4 1.6 0l7.6-3.6 2.2 1.1q1.2.7 0 1.4l-9.8 4.7q-.8.4-1.6 0l-9.8-4.7q-1.2-.7 0-1.4Z";
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden>
      <defs>
        <linearGradient id={gradient} x2=".2" y2="1">
          <stop stopColor="#a7d7ff" /><stop offset="1" stopColor="#579dff" />
        </linearGradient>
      </defs>
      <g fill={`url(#${gradient})`}>
        <path d="M11.2 1.4q.8-.4 1.6 0L22.6 6q1.2.7 0 1.4l-9.8 4.7q-.8.4-1.6 0L1.4 7.4q-1.2-.7 0-1.4Z" />
        <path d={rim} /><path d={rim} transform="translate(0 5.3)" />
      </g>
    </svg>
  );
}

function ThemeScene({ mode }: { mode: Exclude<ThemeMode, "system"> }) {
  return (
    <span className={`h5-theme-scene h5-theme-scene--${mode}`} data-lake={mode === "light" ? "evening" : "predawn"}>
      <span className="h5-theme-nav"><i /><i /><i /><i /></span>
      <span className="h5-theme-panel">
        <span className="h5-theme-lines"><i /><i /><i /></span>
        <span className="h5-theme-bars"><i /><i /><i /><i /></span>
      </span>
    </span>
  );
}

export function H5ThemePreview({ mode }: { mode: ThemeMode }) {
  return (
    <span className="h5-theme-preview" aria-hidden>
      {mode === "system" ? <><ThemeScene mode="light" /><ThemeScene mode="dark" /></> : <ThemeScene mode={mode} />}
    </span>
  );
}
