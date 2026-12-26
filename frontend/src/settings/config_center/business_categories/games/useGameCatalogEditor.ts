import { useRef, useState } from "react";
import { gameCatalogApi, type CatalogEntry } from "../../../../shared/api/gameCatalog.api";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import type { GameCatalog } from "./useGameCatalog";

export function useGameCatalogEditor(game: { id: number }, catalog: GameCatalog) {
  const {
    setRefresh, setRows, kind, pageInfo, query, pageSize, onPageChange, loadError, loading, setLoading,
    listSession
  } = catalog;
  const session = useRequestSession(game.id);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<CatalogEntry>();
  const [name, setName] = useState("");
  const [aliases, setAliases] = useState("");
  const [rarity, setRarity] = useState("");
  const [grade, setGrade] = useState("");
  const [active, setActive] = useState(true);
  const [heroQuery, setHeroQuery] = useState("");
  const [hero, setHero] = useState<number>();
  const [error, setError] = useState<NormalizedError | null>(null);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  function edit(row?: CatalogEntry) {
    setAdding(false);
    setEditing(row);
    setName(row?.name ?? "");
    setAliases(row?.aliases.join("，") ?? "");
    setRarity(row?.rarity ?? "");
    setGrade(row?.value_grade ?? "");
    setActive(row?.is_active ?? true);
    setHeroQuery("");
    setHero(row?.hero_id ?? undefined);
    setError(null);
  }

  const unavailable = loading || Boolean(loadError);
  const actionsDisabled = unavailable || saving;

  async function save() {
    if (lock.current || actionsDisabled) return;
    lock.current = true;
    const token = session.start();
    setSaving(true);
    setError(null);
    try {
      const saved = await gameCatalogApi.save(game.id, {
        id: editing?.id, revision: editing?.revision ?? 0, kind, name: name.trim(),
        aliases: aliases.split(/[,，、]/).map(a => a.trim()).filter(Boolean), hero_id: hero ?? null,
        rarity: rarity.trim(), value_grade: grade.trim(), is_active: active,
      });
      if (!session.isCurrent(token)) return;
      setRows(old => editing ? old.map(r => r.id === saved.id ? saved : r) : [saved, ...old]);
      edit();
      if (pageInfo) {
        listSession.invalidate();
        if (!editing && !query.trim()) onPageChange(Math.ceil((pageInfo.total + 1) / pageSize), pageSize);
        setLoading(true);
        setRefresh(n => n + 1);
      }
    } catch (reason) {
      if (session.isCurrent(token)) setError(normalizeError(reason));
    } finally {
      lock.current = false;
      if (session.isCurrent(token)) setSaving(false);
    }
  }

  const drafting = !!editing || !!name || !!aliases || !!hero || !!rarity || !!grade || !active;
  const editorOpen = adding || drafting;
  return {
    adding, setAdding, editing, name, setName, aliases, setAliases, rarity, setRarity, grade, setGrade,
    active, setActive, heroQuery, setHeroQuery, hero, setHero, error, setError, saving, setSaving, edit,
    unavailable, actionsDisabled, save, drafting, editorOpen
  };
}
