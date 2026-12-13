import { useCallback, useMemo } from "react";
import { aiFinderApi } from "@/shared/api/aiFinder.api";
import type { CatalogEntry, CatalogKind } from "@/shared/api/gameCatalog.api";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { ErrorBanner, Select } from "@/shared/ui";

type Suggestion = { name: string; aliases: string[]; heroId?: number; existing?: CatalogEntry };

export function CatalogAliasPicker({ game, rows, kind, disabled, select }: {
  game: string; rows: CatalogEntry[]; kind: CatalogKind; disabled: boolean;
  select: (suggestion: Suggestion) => void;
}) {
  const load = useCallback(() => aiFinderApi.glossary.get(), []);
  const { data, loading, error, reload } = useSettingsResource(load);
  const options = useMemo(() => {
    const heroes = new Map(rows.filter(r => r.kind === "hero").map(r => [r.name, r.id]));
    const index = new Map(rows.filter(r => r.kind === kind).map(r => [JSON.stringify([r.hero_id, r.name]), r]));
    const candidates = new Map<string, Suggestion>();
    for (const word of data ?? []) {
      if (word.game !== game || word.type !== kind) continue;
      const heroId = kind === "skin" ? heroes.get(word.hero ?? "") : undefined;
      if (kind === "skin" && !heroId) continue;
      const key = JSON.stringify([heroId ?? null, word.canonical]);
      const existing = index.get(key);
      const entry = candidates.get(key) ?? { name: word.canonical, aliases: [], existing, heroId };
      if (word.alias !== word.canonical && !existing?.aliases.includes(word.alias)) entry.aliases.push(word.alias);
      if (!existing || entry.aliases.length) candidates.set(key, entry);
    }
    return Array.from(candidates, ([value, entry]) => {
      const owner = entry.heroId ? rows.find(r => r.id === entry.heroId)?.name + " · " : "";
      const label = owner + entry.name + (entry.aliases.length ? "（" + entry.aliases.join("、") + "）" : "");
      return { value, label, entry };
    });
  }, [game, rows, kind, data]);

  if (error) return <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />;
  if (!options.length) return null;
  return <Select showSearch optionFilterProp="label" className="game-catalog__body" value={undefined}
    aria-label="从找号简称库带入" placeholder={`从找号简称库带入（${options.length} 项待核对，保存后生效）`}
    options={options} disabled={disabled || loading}
    onChange={key => {
      const selected = options.find(item => item.value === key);
      if (selected) select(selected.entry);
    }} />;
}
