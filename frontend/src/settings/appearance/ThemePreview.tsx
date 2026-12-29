import type { ThemeMode } from "@/shared/state/theme";

function ThemeScene({ mode }: { mode: Exclude<ThemeMode, "system"> }) {
  return (
    <span className={`appearance-theme-scene appearance-theme-scene--${mode}`}>
      <span className="appearance-theme-nav"><i /><i /><i /><i /></span>
      <span className="appearance-theme-panel">
        <span className="appearance-theme-lines"><i /><i /><i /></span>
        <span className="appearance-theme-bars"><i /><i /><i /><i /></span>
      </span>
    </span>
  );
}

export function ThemePreview({ mode }: { mode: ThemeMode }) {
  return (
    <span className="appearance-theme-preview" aria-hidden>
      {mode === "system" ? <><ThemeScene mode="light" /><ThemeScene mode="dark" /></> : <ThemeScene mode={mode} />}
    </span>
  );
}
