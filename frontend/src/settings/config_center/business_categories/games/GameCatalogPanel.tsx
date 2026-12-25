import { FilteredListEmpty } from "@/shared/ui/FilteredListEmpty";
import { useOverlayFocusReturn } from "@/shared/hooks/useOverlayFocusReturn";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { useFilterPagination } from "@/shared/hooks/useFilterPagination";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { assertPageResponse, isValidFacetCounts } from "@/shared/lib/pageResponse";
import { useListViewColumns } from "@/shared/lib/listColumns";
import type { ColumnsType } from "antd/es/table";
import { SearchField } from "@/shared/ui/SearchInput";
import { ReadOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { LibraryTransfer } from "@/settings/shared/LibraryTransfer";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { CatalogSuggestions } from "./CatalogSuggestions";
import { CatalogImages } from "./CatalogImages";
import { CatalogSkinPriority } from "./CatalogSkinPriority";
import { useSession } from "@/shared/state/session";
import { appMessage } from "@/shared/ui/appFeedback";
import { Checkbox, Drawer, Dropdown, Input, type InputRef, Space, Tabs, Typography } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { gameCatalogApi, type CatalogEntry, type CatalogKind, type CatalogPage } from "../../../../shared/api/gameCatalog.api";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import { DataTable, ErrorBanner, FormField, HelpHint, PermissionButton, Select, StatusTag } from "../../../../shared/ui";
import "@/shared/ui/GameRecordEditor.css";

const labels = { hero: "英雄", skin: "皮肤", item: "道具", term: "行业术语" };

const mobilePageSize = 12;

// 只供本次打开的第一页消费，不跨抽屉缓存游戏资料。
export function startMobileCatalog(game: number) {
  const controller = new AbortController();
  const request = gameCatalogApi.list(game, { kind: "hero", limit: mobilePageSize, offset: 0 }, controller.signal);
  // 在抽屉挂载前也能接住拒绝，读取时仍由列表统一显示错误。
  void request.catch(() => {});
  return { request, controller };
}

export function GameCatalogPanel({ game, close, initial }: { initial?: ReturnType<typeof startMobileCatalog>; game: { id: number; name: string; is_active: boolean }; close: () => void }) {
  const { can } = useSession();
  const mobile = useH5Viewport();
  useOverlayFocusReturn(!mobile);
  const [priority, setPriority] = useState<CatalogEntry>();
  const [imageEntry, setImageEntry] = useState<number>();
  const session = useRequestSession(game.id);
  const listSession = useRequestSession(game.id);
  const firstRead = useRef(initial);
  const [suggest, setSuggest] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [rows, setRows] = useState<CatalogEntry[]>([]);
  const [kind, setKind] = useState<CatalogKind>("hero");
  const [pageInfo, setPageInfo] = useState<Pick<CatalogPage, "counts" | "heroes" | "total">>();
  const legacyLoad = useRef<{ game: number; refresh: number }>();
  const [adding, setAdding] = useState(false);
  // 手机端首次展开才挂载导入导出区，收起后保留已选文件。
  const [transferOpen, setTransferOpen] = useState<boolean | undefined>(mobile ? undefined : false);
  const [editing, setEditing] = useState<CatalogEntry>();
  const [name, setName] = useState("");
  const [aliases, setAliases] = useState("");
  const [rarity, setRarity] = useState("");
  const [grade, setGrade] = useState("");
  const [active, setActive] = useState(true);
  const [heroQuery, setHeroQuery] = useState("");
  const [hero, setHero] = useState<number>();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim().toLowerCase()), 180);
    return () => window.clearTimeout(timer);
  }, [query]);
  const { arrange, view: listView } = useListViewColumns("GAME_CATALOG");
  const { page, pageSize, onPageChange } = useFilterPagination(JSON.stringify([game.id, kind, debouncedQuery]), listView?.page_size ?? mobilePageSize);
  const correcting = usePageCorrection(page, pageSize, pageInfo?.total, next => onPageChange(next, pageSize), { includeMobile: true });
  const [error, setError] = useState<NormalizedError | null>(null);
  const [loadError, setLoadError] = useState<NormalizedError | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const transfer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (transferOpen) transfer.current?.scrollIntoView?.({ block: "nearest" });
  }, [transferOpen]);
  const lock = useRef(false);
  const searchRef = useRef<InputRef>(null);
  const editor = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const { triggerId } = useInlineEditorFocus(mobile, editing ? `edit-${editing.id}` : null, saving, editor);
  const { triggerId: detailTrigger } = useInlineEditorFocus(mobile,
    priority ? `priority-${priority.id}` : imageEntry != null ? `images-${imageEntry}` : suggest ? "suggest" : null,
    saving || loading, detail);

  useEffect(() => {
    if (legacyLoad.current?.game === game.id && legacyLoad.current.refresh === refresh) return;
    if (query.trim().toLowerCase() !== debouncedQuery) return;
    const { token, signal } = listSession.startRead();
    setLoading(true);
    const pending = firstRead.current;
    firstRead.current = undefined;
    const useInitial = pending && mobile && pageSize === mobilePageSize && kind === "hero" && page === 1 && !debouncedQuery && !refresh;
    if (useInitial) signal.addEventListener("abort", () => pending.controller.abort(), { once: true });
    else pending?.controller.abort();
    const read = useInitial ? pending.request : gameCatalogApi.list(game.id, {
      kind, limit: pageSize, offset: (page - 1) * pageSize,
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
  }, [game.id, mobile, listSession, refresh, kind, page, pageSize, query, debouncedQuery]);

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
  const fullName = (row: CatalogEntry) => row.hero_id ? heroes.get(row.hero_id) + "·" + row.name : row.name;
  const imageRow = imageEntry == null ? undefined : rows.find(r => r.id === imageEntry);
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
    if (!entries || !searchFields) return entries ?? [];
    return entries.filter((_, index) => searchFields[index].some(value => value?.includes(keyword)));
  }, [entries, searchFields, keyword]);
  const canPrioritize = kind === "skin" && game.is_active &&
    can("artwork.use") && can("artwork.value.manage");
  const drafting = !!editing || !!name || !!aliases || !!hero || !!rarity || !!grade || !active;
  const editorOpen = adding || drafting;
  useEffect(() => {
    if (mobile && editorOpen && !suggest) editor.current?.scrollIntoView?.({ block: "nearest" });
  }, [mobile, editorOpen, editing, suggest]);
  const columns: ColumnsType<CatalogEntry> = [
    { key: "name", title: kind === "term" ? "标准词" : "名称", render: (_, row) => <Space wrap>
      <span>{row.name}</span>
      {row.is_active === false ? <StatusTag status="DISABLED" label="已停用" />
        : !game.is_active ? <StatusTag status="DISABLED" label="游戏已停用" />
        : row.hero_id && inactiveHeroes.has(row.hero_id) ? <StatusTag status="DISABLED" label="英雄已停用" /> : null}
    </Space> },
    ...(kind === "skin" ? [{ key: "hero", title: "所属英雄", render: (_: unknown, row: CatalogEntry) => heroes.get(row.hero_id!) }] : []),
    { key: "aliases", title: kind === "term" ? "别名" : "简称", render: (_, row) => row.aliases.join("、") || "—" },
    ...(kind !== "term" ? [{ key: "grade", title: mobile ? "稀有/等级" : "稀有属性 / 价值等级", render: (_: unknown, row: CatalogEntry) =>
      [row.rarity, row.value_grade].filter(Boolean).join(" / ") || "—" }] : []),
    ...(mobile && kind === "term" ? [{ key: "status", title: "状态", render: (_: unknown, row: CatalogEntry) =>
      row.is_active === false ? "已停用" : "启用" }] : []),
    { key: mobile ? "edit" : "actions", title: "操作", render: (_, row) => <Space wrap>
      <PermissionButton permission="order-type.manage" id={triggerId(`edit-${row.id}`)} size={mobile ? undefined : "small"} disabled={actionsDisabled || (mobile && drafting)} onClick={() => edit(row)}>编辑</PermissionButton>
      {mobile && kind !== "term" && can("order-type.manage") && <Dropdown trigger={["click"]} menu={{
        items: [
          { key: "images", label: "参考图 (" + (row.reference_images?.length ?? 0) + ")", onClick: () => setImageEntry(row.id) },
          ...(canPrioritize && row.hero_id && heroes.has(row.hero_id)
            ? [{ key: "priority", label: "品质与展示优先级", onClick: () => setPriority(row) }] : []),
        ],
      }}>
        <PermissionButton permission="order-type.manage" disabled={actionsDisabled || drafting} aria-label={fullName(row) + "更多操作"}>更多</PermissionButton>
      </Dropdown>}
      {!mobile && kind !== "term" && <PermissionButton permission="order-type.manage" id={detailTrigger(`images-${row.id}`)} size={mobile ? undefined : "small"} disabled={actionsDisabled || drafting}
        aria-label={fullName(row) + "参考图"} onClick={() => setImageEntry(row.id)}>参考图 ({row.reference_images?.length ?? 0})</PermissionButton>}
      {!mobile && canPrioritize && row.hero_id && heroes.has(row.hero_id) &&
        <PermissionButton permission="artwork.value.manage" id={detailTrigger(`priority-${row.id}`)} size={mobile ? undefined : "small"} disabled={actionsDisabled || drafting}
          aria-label={fullName(row) + "展示优先级"}
          onClick={() => setPriority(row)}>品质与展示优先级</PermissionButton>}
    </Space> },
  ];
  const heroLimit = 50;
  const largeHeroList = heroOptions.length > 100;
  const matchingHeroes = useMemo(() => {
    if (!largeHeroList) return heroOptions;
    const word = heroQuery.trim().toLowerCase();
    return word ? heroOptions.filter(option => option.label.toLowerCase().includes(word)) : heroOptions;
  }, [heroOptions, heroQuery, largeHeroList]);
  const visibleHeroes = largeHeroList ? matchingHeroes.slice(0, heroLimit) : matchingHeroes;
  const selectedHero = hero == null ? undefined : heroOptions.find(option => option.value === hero);
  const owner = kind === "skin" && <Select showSearch optionFilterProp="label" placeholder="所属英雄" aria-label="所属英雄"
    className="game-catalog__hero" disabled={saving} value={hero} onChange={setHero}
    filterOption={largeHeroList ? false : undefined}
    searchValue={largeHeroList ? heroQuery : undefined} onSearch={largeHeroList ? setHeroQuery : undefined}
    onOpenChange={open => { if (!open) setHeroQuery(""); }}
    options={selectedHero && !heroQuery && !visibleHeroes.some(option => option.value === hero)
      ? [selectedHero, ...visibleHeroes] : visibleHeroes}
    popupRender={matchingHeroes.length > heroLimit && largeHeroList
      ? menu => <>{menu}<Typography.Text type="secondary">输入英雄名称可查看更多结果</Typography.Text></>
      : undefined} />;
  const titleField = <Input aria-label="标准名称" placeholder={kind === "term" ? "标准词，如全皮肤" : labels[kind] + "名称"} value={name} disabled={saving}
    maxLength={100} onChange={e => setName(e.target.value)} />;
  const aliasField = <Input aria-label={kind === "term" ? "别名" : "简称"} placeholder={kind === "term" ? "别名，如全皮、满皮" : "多个简称用逗号分隔"} value={aliases} disabled={saving}
    onChange={e => setAliases(e.target.value)} />;
  const rarityField = <Input aria-label="稀有属性" placeholder="稀有属性，如限定" value={rarity} disabled={saving}
    maxLength={50} onChange={e => setRarity(e.target.value)} />;
  const gradeField = <Input aria-label="价值等级" placeholder="价值等级，如 S 级" value={grade} disabled={saving}
    maxLength={30} onChange={e => setGrade(e.target.value)} />;
  const enabled = <Checkbox disabled={saving} checked={active} onChange={e => setActive(e.target.checked)}>启用</Checkbox>;
  const actions = <>
    <PermissionButton permission="order-type.manage" type="primary" loading={saving}
      disabled={unavailable || !name.trim() || (kind === "skin" && !hero)} onClick={save}>
      {editing ? "保存修改" : "新增" + labels[kind]}
    </PermissionButton>
    {!editing && game.is_active && <PermissionButton permission="order-type.manage" id={detailTrigger("suggest")}
      disabled={actionsDisabled || !!name || !!aliases || !!rarity || !!grade || !active ||
        (kind === "skin" && (!hero || inactiveHeroes.has(hero)))}
      title={kind === "skin" ? "先选择所属英雄，再生成皮肤预览" : "预览当前类别的新资料或新别名"}
      onClick={() => setSuggest(true)}>AI 补充</PermissionButton>}
    {(drafting || (mobile && adding)) && <PermissionButton permission="order-type.manage" disabled={saving} onClick={() => edit()}>{mobile && !editing ? "取消" : "取消编辑"}</PermissionButton>}
  </>;
  const editorTitle = (editing ? "编辑" : "新增") + labels[kind];
  const hint = kind === "term" ? "行业术语仅在本游戏生效。多个别名可用逗号分隔，英雄、皮肤和道具的简称请在对应分类维护。"
    : `停用游戏或英雄后，所属资料暂停用于 AI。保存资料后可添加参考图${canPrioritize ? "，并设置皮肤品质和展示优先级" : ""}。`;
  const searchTitle = kind === "term" ? "搜索标准词或别名" : "搜索名称、简称、所属英雄、稀有属性或价值等级";
  const search = <SearchField ref={searchRef} className={mobile ? undefined : "ui-filter-search"} aria-label={searchTitle} title={searchTitle} placeholder={kind === "term" ? "搜索标准词或别名" : mobile ? "搜名称、简称或属性" : "搜名称、简称、英雄或属性"}
        value={query} onChange={e => setQuery(e.target.value)} />;
  return <Drawer extra={mobile && !priority && !imageRow && !suggest && (
    <PermissionButton permission="order-type.manage" type="text" disabled={saving} aria-expanded={!!transferOpen}
      onClick={() => setTransferOpen(open => !open)}>{transferOpen ? "收起" : "更多"}</PermissionButton>
  )} rootClassName={mobile ? undefined : "settings-overlay desktop-center"} open title={<OverlayTitle icon={<ReadOutlined />}>{game.name + "资料库"}</OverlayTitle>} width={960} onClose={() => { if (!saving) close(); }}
    afterOpenChange={open => {
      if (open && !mobile && document.activeElement === editor.current?.closest(".ant-drawer")) {
        editor.current?.querySelector("input")?.focus();
      }
    }}>
    <div ref={detail} hidden={!priority && !imageRow && !suggest} className={mobile ? undefined : "game-catalog__detail"}>
    {suggest && <CatalogSuggestions game={game.id} kind={kind} hero={hero} onPending={setSaving}
      title={[game.name, hero && heroes.get(hero), labels[kind]].filter(Boolean).join(" · ")}
      close={saved => {
        setSuggest(false);
        if (saved) { setLoading(true); setQuery(""); setError(null); setRefresh(n => n + 1); }
      }} />}
    {imageRow && <CatalogImages key={imageRow.id} entry={imageRow} title={fullName(imageRow)}
      onPending={setSaving} back={() => setImageEntry(undefined)}
      changed={ids => setRows(old => old.map(row => row.id === imageRow.id ? { ...row, reference_images: ids } : row))} />}
    {priority && canPrioritize && <CatalogSkinPriority key={priority.id} gameId={game.id} name={fullName(priority)} onPending={setSaving}
      back={() => setPriority(undefined)} saved={() => { setPriority(undefined); appMessage.success("展示优先级已保存"); }} />}
    </div>
    <div hidden={!!priority || !!imageRow || suggest}>
    <Space direction="vertical" className="game-catalog__body">
      <div ref={transfer} className="game-catalog__transfer" hidden={mobile && !transferOpen}>
        {(!mobile || transferOpen !== undefined) && <LibraryTransfer example={{ game: game.name, kind: "hero", name: "替换为英雄名", aliases: ["替换为别名"] }}
          key={game.id} title="游戏资料" target={{ game: game.id }} disabled={actionsDisabled || drafting}
          onPending={setSaving} reload={() => { setError(null); setLoading(true); setQuery(""); setRefresh(n => n + 1); }}
          read={async () => {
            const entries = await gameCatalogApi.list(game.id);
            const owners = new Map(entries.filter(r => r.kind === "hero").map(r => [r.id, r.name]));
            return entries.map(r => ({
              game: game.name, kind: r.kind, name: r.name, hero: r.hero_id ? owners.get(r.hero_id) : null,
              aliases: r.aliases, rarity: r.rarity, value_grade: r.value_grade, is_active: r.is_active,
            }));
          }} />}
      </div>
      <Tabs tabBarGutter={mobile ? 12 : undefined} activeKey={kind} onChange={k => { setKind(k as CatalogKind); setQuery(""); edit(); }}
        items={Object.entries(labels).map(([key, label]) => ({
          key, disabled: saving, label: label + (mobile ? "(" : " (") + (pageInfo?.counts[key as CatalogKind] ?? groups.get(key)?.length ?? 0) + ")",
        }))} />
      <ErrorBanner error={loadError} retrying={loading} onRetry={saving ? undefined : () => {
        setLoading(true);
        setRefresh(n => n + 1);
      }} />
      <ErrorBanner error={error} />
      {mobile && <div className="ui-h5-list-query">
        {search}
        {!editorOpen && <PermissionButton permission="order-type.manage" type="primary" disabled={actionsDisabled}
          onClick={() => setAdding(true)}>新增{labels[kind]}</PermissionButton>}
      </div>}
      {mobile ? editorOpen && <div ref={editor} className="game-catalog__editor">
        <h2 className="ui-card-heading"><HelpHint label={labels[kind]} text={editorTitle}>{hint}</HelpHint></h2>
        {owner && <label className="h5-settings-field">所属英雄{owner}</label>}
        <label className="h5-settings-field">{kind === "term" ? "标准词" : labels[kind] + "名称"}{titleField}</label>
        <label className="h5-settings-field">{kind === "term" ? "别名" : "简称"}{aliasField}</label>
        {kind !== "term" && <div className="game-catalog__attributes">
          <label className="h5-settings-field">稀有属性{rarityField}</label>
          <label className="h5-settings-field">价值等级{gradeField}</label>
        </div>}
        <Space wrap>{enabled}{actions}</Space>
      </div> : <div ref={editor} className="game-record-editor">
        <h2 className="ui-card-heading"><HelpHint label={labels[kind]} text={editorTitle}>{hint}</HelpHint></h2>
        <div className="form-cols-2">
          {owner && <FormField label="所属英雄" required>{owner}</FormField>}
          <FormField label={kind === "term" ? "标准词" : labels[kind] + "名称"} required>{titleField}</FormField>
          <FormField label={kind === "term" ? "别名" : "简称"}>{aliasField}</FormField>
          {kind !== "term" && <>
            <FormField label="稀有属性">{rarityField}</FormField>
            <FormField label="价值等级">{gradeField}</FormField>
          </>}
        </div>
        <div className="game-record-editor__actions">{enabled}<Space wrap>{actions}</Space></div>
      </div>}
      {!mobile && search}
      {(!loadError || filtered.length > 0) && <DataTable<CatalogEntry> rowKey="id" loading={loading || correcting} rows={filtered}
        {...(pageInfo ? { controlledPaging: true as const, page, total: pageInfo.total, pageSize, onPageChange } : { controlledPaging: false as const, pageSize })}
        resetKey={JSON.stringify([kind, query])}
        emptyText={query.trim() && !error ? <FilteredListEmpty
          subject="资料" shortHint compact={mobile} clearLabel={mobile ? "清空搜索" : "清空筛选"} focusTarget={searchRef} onClear={() => setQuery("")} /> : "暂无" + labels[kind] + "资料"}
        h5Summary={["name", "aliases"]}
        columns={arrange(columns)} />}
    </Space>
    </div>
  </Drawer>;
}
