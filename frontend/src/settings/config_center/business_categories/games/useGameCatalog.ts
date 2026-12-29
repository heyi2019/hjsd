import { useFilterPagination } from "@/shared/hooks/useFilterPagination";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { assertPageResponse, isValidFacetCounts } from "@/shared/lib/lists/pageResponse";
import { useEffect, useMemo, useRef, useState } from "react";
import { gameCatalogApi, type CatalogEntry, type CatalogKind, type CatalogPage } from "../../../../shared/api/gameCatalog.api";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { useRequestSession } from "../../../../shared/hooks/useLatestRequest";

const mobilePageSize = 12;

// 只供本次打开的第一页消费，不跨抽屉缓存游戏资料。
export function startMobileCatalog(game: number) {
  const controller = new AbortController();
  const request = gameCatalogApi.list(game, { kind: "hero", limit: mobilePageSize, offset: 0 }, controller.signal);
  // 在抽屉挂载前也能接住拒绝，读取时仍由列表统一显示错误。
  void request.catch(() => {});
  return { request, controller };
}

export function useGameCatalog(game: { id: number }, mobile: boolean, initial: ReturnType<typeof startMobileCatalog> | undefined, configuredSize?: number | null) {
  const listSession = useRequestSession(game.id);
  const firstRead = useRef(initial);
  const [refresh, setRefresh] = useState(0);
  const [rows, setRows] = useState<CatalogEntry[]>([]);
  const [kind, setKind] = useState<CatalogKind>("hero");
  const [pageInfo, setPageInfo] = useState<Pick<CatalogPage, "counts" | "heroes" | "total">>();
  const legacyLoad = useRef<{ game: number; refresh: number }>();
  const [status, setStatus] = useState<"all" | "active" | "inactive">("all");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const normalized = query.trim().toLowerCase();
  useEffect(() => {
    if (normalized === debouncedQuery) return;
    const timer = window.setTimeout(() => setDebouncedQuery(normalized), 180);
    return () => window.clearTimeout(timer);
  }, [normalized, debouncedQuery]);
  const {
    page, pageSize, onPageChange
  } = useFilterPagination(JSON.stringify([game.id, kind, status, debouncedQuery]), configuredSize ?? mobilePageSize);
  const correcting = usePageCorrection(page, pageSize, pageInfo?.total, next => onPageChange(next, pageSize), { includeMobile: true });
  const [loadError, setLoadError] = useState<NormalizedError | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (legacyLoad.current?.game === game.id && legacyLoad.current.refresh === refresh) return;
    if (normalized !== debouncedQuery) { listSession.invalidate(); setLoading(true); return; }
    const { token, signal } = listSession.startRead();
    setLoading(true);
    const pending = firstRead.current;
    firstRead.current = undefined;
    const useInitial = pending && mobile && pageSize === mobilePageSize && kind === "hero" && page === 1 && status === "all" && !debouncedQuery && !refresh;
    if (useInitial) signal.addEventListener("abort", () => pending.controller.abort(), { once: true });
    else pending?.controller.abort();
    const read = useInitial ? pending.request : gameCatalogApi.list(game.id, {
      kind, limit: pageSize, offset: (page - 1) * pageSize,
      ...(status === "all" ? {} : { active: status === "active" }),
      ...(debouncedQuery ? { keyword: debouncedQuery } : {}),
    }, signal);
    read.then(data => {
      if (!listSession.isCurrent(token)) return;
      if (Array.isArray(data)) {
        legacyLoad.current = { game: game.id, refresh };
        setPageInfo(undefined);
        setRows(data);
      } else {
        assertPageResponse(data, "游戏资料分页数据不完整");
        if (!Array.isArray(data.heroes) || !isValidFacetCounts(data.total, data.counts)) {
          throw new Error("游戏资料分页数据不完整");
        }
        setPageInfo({ counts: data.counts, heroes: data.heroes, total: data.total });
        setRows(data.items);
      }
      setLoadError(null);
    }).catch(reason => {
      if (!listSession.isCurrent(token)) return;
      setLoadError(normalizeError(reason));
    }).finally(() => {
      if (listSession.isCurrent(token)) setLoading(false);
    });
  }, [game.id, mobile, listSession, refresh, kind, page, pageSize, normalized, status, debouncedQuery]);

  const { heroes, inactiveHeroes, heroOptions, groups } = useMemo(() => {
    const heroes = new Map<number, string>();
    const inactiveHeroes = new Set<number>();
    const groups = new Map<string, CatalogEntry[]>();
    for (const row of rows) {
      const group = groups.get(row.kind);
      if (group) group.push(row);
      else groups.set(row.kind, [row]);
    }
    for (const row of pageInfo?.heroes ?? groups.get("hero") ?? []) {
      heroes.set(row.id, row.name);
      if (row.is_active === false) inactiveHeroes.add(row.id);
    }
    const heroOptions = Array.from(heroes, ([value, label]) => ({ value, label }));
    return { heroes, inactiveHeroes, heroOptions, groups };
  }, [rows, pageInfo]);
  const fullName = (row: CatalogEntry) => row.hero_id ? (heroes.get(row.hero_id) ?? "未知英雄") + "·" + row.name : row.name;
  const entries = groups.get(kind);
  const keyword = query.trim().toLowerCase();
  const searching = Boolean(keyword);
  // 仅在搜索时整理当前页签，保留字段边界，避免名称与别名拼接后误匹配。
  const searchFields = useMemo(() => {
    if (pageInfo || !searching || !entries) return null;
    return entries.map(row =>
      [row.name, ...row.aliases, row.rarity, row.value_grade, heroes.get(row.hero_id ?? 0)]
        .map(value => value?.toLowerCase()));
  }, [entries, heroes, searching, pageInfo]);
  const filtered = useMemo(() => {
    if (!entries || pageInfo || (!searchFields && status === "all")) return entries ?? [];
    return entries.filter((row, index) =>
      (status === "all" || (row.is_active !== false) === (status === "active")) &&
      (!searchFields || searchFields[index].some(value => value?.includes(keyword))));
  }, [entries, pageInfo, searchFields, keyword, status]);
  return {
    setRefresh, rows, setRows, kind, setKind, pageInfo, query, setQuery, page, pageSize, onPageChange,
    correcting, loadError, loading, setLoading, heroes, inactiveHeroes, heroOptions, groups, fullName,
    filtered, listSession, status, setStatus
  };
}

export type GameCatalog = ReturnType<typeof useGameCatalog>;
