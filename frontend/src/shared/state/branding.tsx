import { onForegroundReturn } from "../reload/foregroundReturn";
import { brandingEntry } from "./settingsEntryRead";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { brandingApi, brandingManifestUrl, DEFAULT_BRANDING, logoUrl, validateBranding, type Branding } from "../api/branding.api";
import { useLatestRequest } from "../hooks/useLatestRequest";
import { connectionRestored } from "../reload/recoveryPolicy";

const BrandingContext = createContext(DEFAULT_BRANDING);
const changed = "erp:branding-changed";
const storageKey = "erp.public-branding";

// 仅保存公开名称与图片摘要，避免刷新时闪回默认名称。编辑面板始终向服务端读取最新值。
function initialBranding() {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) return validateBranding(JSON.parse(saved));
  } catch { /* 隐私模式或旧缓存无效时使用内置标识。 */ }
  return DEFAULT_BRANDING;
}

export function useBranding() {
  const branding = useContext(BrandingContext);
  // 只对原厂名称保留原有的 ERP 副标。自定义名称按输入原样展示。
  const isDefaultName = branding.name === DEFAULT_BRANDING.name;
  return { ...branding, isDefaultName, shortName: isDefaultName ? "宜游轩" : branding.name };
}

export function announceBranding(value: Branding) {
  window.dispatchEvent(new CustomEvent(changed, { detail: value }));
}

function updateDocument({ name, logo }: Branding) {
  document.title = name;
  const customName = name !== DEFAULT_BRANDING.name;
  // 仅使用首字的数字字符引用，名称不能成为 SVG 标记或资源地址。
  const monogram = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#0757c7"/>'
    + '<text x="32" y="46" font-family="sans-serif" font-size="40" text-anchor="middle" fill="white">&#' + name.codePointAt(0) + ';</text></svg>';
  const src = logo ? logoUrl(logo) : customName ? "data:image/svg+xml," + encodeURIComponent(monogram) : null;
  const manifest = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (manifest) manifest.href = src ? brandingManifestUrl() : "/manifest.json";
  for (const [rel, size, fallback] of [["icon", 192, "/android-icon-192.png"], ["apple-touch-icon", 180, "/apple-touch-icon.png"]] as const) {
    const link = document.querySelector<HTMLLinkElement>('link[rel="' + rel + '"]');
    if (!link) continue;
    link.type = !logo && customName ? "image/svg+xml" : "image/png";
    link.setAttribute("sizes", logo ? "512x512" : customName ? "any" : size + "x" + size);
    link.href = src ?? fallback;
  }
}

export function BrandingProvider({ children, initialWait }: { children: ReactNode; initialWait?: () => Promise<void> | undefined }) {
  const [branding, setBranding] = useState(initialBranding);
  const request = useLatestRequest();
  useEffect(() => {
    const apply = (next: Branding) => {
      setBranding(old => old.name === next.name && old.logo === next.logo ? old : next);
      try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* 存储不可用不影响本页。 */ }
    };
    let initial = true;
    const refresh = async () => {
      brandingEntry.clear();
      if (document.hidden) return;
      const { token, signal } = request.startRead();
      // 同一轮聚焦和恢复可见事件合并为一次请求。
      // 仅首次品牌读取给工作台汇总让行。恢复、跨标签和保存均不等待。
      const first = initial;
      const wait = first ? initialWait?.() : undefined;
      initial = false;
      await wait;
      if (!request.isCurrent(token)) return;
      try {
        const response = brandingApi.read(signal);
        if (first) brandingEntry.offer(response, () => request.isCurrent(token));
        const next = await response;
        if (request.isCurrent(token)) apply(next);
      } catch {
        // 断网保留最近一次有效结果，首次读取失败也不影响登录。
      }
    };
    const saved = (event: Event) => {
      brandingEntry.clear();
      request.invalidate();
      apply((event as CustomEvent<Branding>).detail);
    };
    const sync = (event: StorageEvent) => { if (event.key === storageKey) void refresh(); };
    void refresh();
    window.addEventListener(changed, saved);
    window.addEventListener("storage", sync);
    const stopForeground = onForegroundReturn(refresh);
    window.addEventListener(connectionRestored, refresh);
    return () => {
      brandingEntry.clear();
      window.removeEventListener(changed, saved);
      window.removeEventListener("storage", sync);
      stopForeground();
      window.removeEventListener(connectionRestored, refresh);
    };
  }, [request, initialWait]);
  useEffect(() => { updateDocument(branding); }, [branding]);
  return <BrandingContext.Provider value={branding}>{children}</BrandingContext.Provider>;
}
