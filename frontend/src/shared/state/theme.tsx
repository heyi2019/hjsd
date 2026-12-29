/**
 * 主题（亮/暗）状态层。
 * - 初值：localStorage > 浅色。
 * - data-theme 控制浅/深语义色，科技黑在深色之上通过 data-dark-surface 覆盖背景层。
 * - 持久化到 localStorage，刷新不丢。
 *
 * 暗色双轨：自定义 CSS 由 data-theme 接管；antd 组件内部由 antdTheme.darkAlgorithm
 * 接管（见 antdTheme.ts 的 buildTheme）。两者必须同时切，缺一则半边仍是浅色。
 */
import { readAppearance, saveAppearance } from "./appearanceStorage";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type ThemeMode = "system" | "light" | "dark" | "black";
export type ResolvedThemeMode = "light" | "dark";

const STORAGE_KEY = "heijin-theme-mode";

function resolveSystem(): ResolvedThemeMode {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function resolveMode(mode: ThemeMode): ResolvedThemeMode {
  if (mode === "system") return resolveSystem();
  return mode === "black" ? "dark" : mode;
}

function applyMode(mode: ThemeMode, resolvedMode = resolveMode(mode)) {
  const root = document.documentElement;
  root.dataset.theme = resolvedMode;
  if (mode === "black") root.dataset.darkSurface = mode;
  else delete root.dataset.darkSurface;
}

function resolveInitial(): ThemeMode {
  if (typeof window === "undefined") return "light";
  const stored = readAppearance(STORAGE_KEY);
  const mode = stored === "dark" || stored === "light" || stored === "system" || stored === "black" ? stored : "light";
  applyMode(mode);
  return mode;
}

interface ThemeValue {
  mode: ThemeMode;
  resolvedMode: ResolvedThemeMode;
  setMode: (mode: ThemeMode) => void;
  toggle: () => void;
}

const ThemeContext = createContext<ThemeValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(resolveInitial);
  const [resolvedMode, setResolvedMode] = useState(() => resolveMode(mode));

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return undefined;
    const sync = () => {
      if (mode === "system") {
        const next = resolveSystem();
        setResolvedMode(next);
        applyMode(mode, next);
      }
    };
    sync();
    media.addEventListener?.("change", sync);
    return () => media.removeEventListener?.("change", sync);
  }, [mode]);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    const resolved = resolveMode(next);
    setResolvedMode(resolved);
    applyMode(next, resolved);
    saveAppearance(STORAGE_KEY, next);
  }, []);

  const toggle = useCallback(() => setMode(mode === "dark" || mode === "black" ? "light" : "dark"), [mode, setMode]);

  const value = useMemo(() => ({ mode, resolvedMode, setMode, toggle }), [mode, resolvedMode, setMode, toggle]);

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme 必须在 ThemeProvider 内使用");
  return ctx;
}
