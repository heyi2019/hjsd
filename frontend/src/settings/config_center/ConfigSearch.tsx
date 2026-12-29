import { useRef, type ReactNode } from "react";
import type { InputRef } from "antd";
import { SearchField } from "@/shared/ui/filters/SearchInput";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import type { ConfigGroup, ConfigItem } from "./useConfigGroups";

export function ConfigSearch({ query, change, matches, prefix }: {
  query: string; change: (query: string) => void; matches: ConfigGroup[]; prefix?: ReactNode;
}) {
  const count = matches.reduce((sum, group) => sum + group.items.length, 0);
  const input = useRef<InputRef>(null);
  const clear = () => { change(""); input.current?.focus(); };
  return <div className="config-search">
    <SearchField ref={input} aria-label="搜索配置" placeholder="搜索配置名称或用途" prefix={prefix}
      allowClear={false} value={query} onChange={event => change(event.target.value)}
      onKeyDown={event => { if (event.key === "Escape" && !event.nativeEvent.isComposing) clear(); }}
      suffix={query ? <LocalActionButton size="small" type="text" aria-label="清空配置搜索" onResetFilter={clear}>清空</LocalActionButton> : <span aria-hidden="true" />} />
    {query.trim() && <small role="status">{count ? "匹配 " + count + " 项" : "未找到匹配的配置"}</small>}
  </div>;
}

export function ConfigHighlight({ text, query }: { text: string; query: string }) {
  const term = query.trim();
  if (!term) return <>{text}</>;
  const parts = text.split(new RegExp("(" + term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "gi"));
  return <>{parts.map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)}</>;
}

export function ConfigLabel({ item, query, group }: { item: ConfigItem; query: string; group?: string }) {
  const title = item.navLabel ?? item.label;
  const term = query.trim().toLowerCase();
  const hint = term && !title.toLowerCase().includes(term)
    ? [group, item.label, item.summary].find(value => value?.toLowerCase().includes(term)) : undefined;
  return <span className="config-label">
    <span><ConfigHighlight text={title} query={query} /></span>
    {hint && <small aria-hidden="true"><ConfigHighlight text={hint} query={query} /></small>}
  </span>;
}
