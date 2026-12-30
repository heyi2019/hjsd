import { FilteredListEmpty } from "@/shared/ui/lists/FilteredListEmpty";
import { useOverlayFocusReturn } from "@/shared/hooks/useOverlayFocusReturn";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import type { ColumnsType } from "antd/es/table";
import { SearchField } from "@/shared/ui/filters/SearchInput";
import { ReadOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { LibraryTransfer } from "@/settings/shared/LibraryTransfer";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { CatalogSuggestions } from "./CatalogSuggestions";
import { CatalogImages } from "./CatalogImages";
import { CatalogSkinPriority } from "./CatalogSkinPriority";
import { useSession } from "@/shared/state/session";
import { appMessage } from "@/shared/ui/appFeedback";
import { Drawer, Dropdown, type InputRef, Space, Tabs, Segmented } from "antd";
import { useEffect, useRef, useState } from "react";
import { gameCatalogApi, type CatalogEntry, type CatalogKind } from "../../../../shared/api/gameCatalog.api";
import { DataTable, ErrorBanner, PermissionButton, StatusTag } from "../../../../shared/ui";
import { useGameCatalog, type startMobileCatalog } from "./useGameCatalog";
import { useGameCatalogEditor } from "./useGameCatalogEditor";
import "@/shared/ui/GameRecordEditor.css";

import { GameCatalogEditor, labels } from "./GameCatalogEditor";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { SettingsLeaveGuard } from "@/settings/shared/SettingsLeaveGuard";

export function GameCatalogPanel({ game, close, initial, onChanged }: { onChanged?: () => void; initial?: ReturnType<typeof startMobileCatalog>; game: { id: number; name: string; is_active: boolean }; close: () => void }) {
  const { can } = useSession();
  const mobile = useH5Viewport();
  const { arrange, view: listView } = useListViewColumns("GAME_CATALOG");
  const catalog = useGameCatalog(game, mobile, initial, listView?.page_size);
  const {
    setRefresh, rows, setRows, kind, setKind, pageInfo, query, setQuery, page, pageSize, onPageChange,
    correcting, loadError, loading, setLoading, heroes, inactiveHeroes, status, setStatus, groups, fullName,
    filtered
  } = catalog;
  const state = useGameCatalogEditor(game, catalog, onChanged);
  const { setAdding, editing, active, hero, error, setError, saving, setSaving, edit,
    actionsDisabled, save, drafting, editorOpen, dirty } = state;
  const [disableOpen, setDisableOpen] = useState(false);
  const [discard, setDiscard] = useState<() => void>();
  const [detailDirty, setDetailDirty] = useState(false);
  function leave(next: () => void) {
    if (saving) return;
    if (dirty || detailDirty) setDiscard(() => next);
    else next();
  }
  function back() {
    setDetailDirty(false);
    setImageEntry(undefined);
    setPriority(undefined);
    setSuggest(false);
  }
  useOverlayFocusReturn(!mobile);
  const [priority, setPriority] = useState<CatalogEntry>();
  const [imageEntry, setImageEntry] = useState<number>();
  const [suggest, setSuggest] = useState(false);
  // 手机端首次展开才挂载导入导出区，收起后保留已选文件。
  const [transferOpen, setTransferOpen] = useState<boolean | undefined>(mobile ? undefined : false);
  const transfer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (transferOpen) transfer.current?.scrollIntoView?.({ block: "nearest" });
  }, [transferOpen]);
  const searchRef = useRef<InputRef>(null);
  const editor = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const { triggerId } = useInlineEditorFocus(mobile, editing ? `edit-${editing.id}` : null, saving, editor);
  const { triggerId: detailTrigger } = useInlineEditorFocus(mobile,
    priority ? `priority-${priority.id}` : imageEntry != null ? `images-${imageEntry}` : suggest ? "suggest" : null,
    saving || loading, detail);

  const imageRow = imageEntry == null ? undefined : rows.find(r => r.id === imageEntry);
  const canPrioritize = kind === "skin" && game.is_active &&
    can("artwork.use") && can("artwork.value.manage");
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
      <PermissionButton permission="order-type.manage" id={triggerId(`edit-${row.id}`)} size={mobile ? undefined : "small"} disabled={actionsDisabled || (mobile && drafting)} onClick={() => leave(() => edit(row))}>编辑</PermissionButton>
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
  const searchTitle = kind === "term" ? "搜索标准词或别名" : "搜索名称、简称、所属英雄、稀有属性或价值等级";
  const search = <SearchField ref={searchRef} className={mobile ? undefined : "ui-filter-search"} aria-label={searchTitle} title={searchTitle} placeholder={kind === "term" ? "搜索标准词或别名" : mobile ? "搜名称、简称或属性" : "搜名称、简称、英雄或属性"}
        value={query} onChange={e => setQuery(e.target.value)} />;
  return <Drawer extra={mobile && !priority && !imageRow && !suggest && (
    <PermissionButton permission="order-type.manage" type="text" disabled={saving} aria-expanded={!!transferOpen}
      onClick={() => setTransferOpen(open => !open)}>{transferOpen ? "收起" : "更多"}</PermissionButton>
  )} rootClassName={mobile ? undefined : "settings-overlay desktop-center"} open title={<OverlayTitle icon={<ReadOutlined />}>{game.name + "资料库"}</OverlayTitle>} width={960} onClose={() => leave(mobile && (priority || imageRow || suggest) ? back : close)}
    afterOpenChange={open => {
      if (open && !mobile && document.activeElement === editor.current?.closest(".ant-drawer")) {
        editor.current?.querySelector("input")?.focus();
      }
    }}>
    <SettingsLeaveGuard dirty={dirty || detailDirty} discard={close} description="离开将丢失尚未保存的游戏资料。" />
    <ConfirmDialog open={!!discard} title="放弃未保存的修改？" description="未保存的修改和待上传的图片将被清除。"
      danger okText="放弃修改" cancelText="继续编辑" onCancel={() => setDiscard(undefined)}
      onConfirm={async () => { setDiscard(undefined); discard?.(); }} />
    <ConfirmDialog open={disableOpen} title={"停用「" + state.name + "」？"} danger
      description={kind === "hero" ? "该英雄和名下皮肤将暂停用于 AI，已有资料保留。" : "该资料将暂停用于 AI，已有记录保留。"}
      okText="确认停用" onCancel={() => setDisableOpen(false)}
      onConfirm={async () => { setDisableOpen(false); await save(); }} />
    <div ref={detail} hidden={!priority && !imageRow && !suggest} className={mobile ? undefined : "game-catalog__detail"}>
    {suggest && <CatalogSuggestions game={game.id} kind={kind} hero={hero} onPending={setSaving}
      title={[game.name, hero && heroes.get(hero), labels[kind]].filter(Boolean).join(" · ")}
      close={saved => {
        setSuggest(false);
        if (saved) { onChanged?.(); setLoading(true); setQuery(""); setError(null); setRefresh(n => n + 1); }
      }} />}
    {imageRow && <CatalogImages key={imageRow.id} entry={imageRow} title={fullName(imageRow)}
      onPending={setSaving} onDirty={setDetailDirty} back={() => leave(back)}
      changed={ids => setRows(old => old.map(row => row.id === imageRow.id ? { ...row, reference_images: ids } : row))} />}
    {priority && canPrioritize && <CatalogSkinPriority key={priority.id} gameId={game.id} name={fullName(priority)} onPending={setSaving}
      onDirty={setDetailDirty} back={() => leave(back)} saved={() => { back(); appMessage.success("展示优先级已保存"); }} />}
    </div>
    <div hidden={!!priority || !!imageRow || suggest}>
    <Space direction="vertical" className="game-catalog__body">
      <div ref={transfer} className="game-catalog__transfer" hidden={mobile && !transferOpen}>
        {(!mobile || transferOpen !== undefined) && <LibraryTransfer example={{ game: game.name, kind: "hero", name: "替换为英雄名", aliases: ["替换为别名"] }}
          key={game.id} title="游戏资料" target={{ game: game.id }} disabled={actionsDisabled || drafting}
          onPending={setSaving} reload={() => { onChanged?.(); setError(null); setLoading(true); setQuery(""); setRefresh(n => n + 1); }}
          read={async () => {
            const entries = await gameCatalogApi.list(game.id);
            const owners = new Map(entries.filter(r => r.kind === "hero").map(r => [r.id, r.name]));
            return entries.map(r => ({
              game: game.name, kind: r.kind, name: r.name, hero: r.hero_id ? owners.get(r.hero_id) : null,
              aliases: r.aliases, rarity: r.rarity, value_grade: r.value_grade, is_active: r.is_active,
            }));
          }} />}
      </div>
      <Tabs tabBarGutter={mobile ? 12 : undefined} activeKey={kind} onChange={k => leave(() => { setKind(k as CatalogKind); setStatus("all"); setQuery(""); edit(); })}
        items={Object.entries(labels).map(([key, label]) => ({
          key, disabled: saving, label: label + (mobile ? "(" : " (") + (pageInfo?.counts[key as CatalogKind] ?? groups.get(key)?.length ?? 0) + ")",
        }))} />
      <ErrorBanner error={loadError} retrying={loading} onRetry={saving ? undefined : () => {
        setLoading(true);
        setRefresh(n => n + 1);
      }} />
      <ErrorBanner error={error} />
      {mobile && <div className="game-catalog__filters">
        {search}
        {!editorOpen && <PermissionButton permission="order-type.manage" type="primary" disabled={actionsDisabled}
          onClick={() => setAdding(true)}>新增{labels[kind]}</PermissionButton>}
      </div>}
      <GameCatalogEditor catalog={catalog} state={state} mobile={mobile} game={game} editor={editor}
        canPrioritize={canPrioritize} detailTrigger={detailTrigger} setSuggest={setSuggest}
        requestSave={() => editing && editing.is_active !== false && !active ? setDisableOpen(true) : void save()}
        cancel={() => leave(() => edit())} />
      <div className="game-catalog__filters">
        {!mobile && search}
        <Segmented aria-label="资料自身状态" value={status} disabled={saving}
          options={[{ label: "不限状态", value: "all" }, { label: "启用中", value: "active" }, { label: "仅停用", value: "inactive" }]}
          onChange={value => setStatus(value as typeof status)} />
        {!loading && !loadError && <small>匹配 {pageInfo?.total ?? filtered.length} 条</small>}
      </div>
      {(!loadError || filtered.length > 0) && <DataTable<CatalogEntry> rowKey="id" loading={loading || correcting} rows={filtered}
        {...(pageInfo ? { controlledPaging: true as const, page, total: pageInfo.total, pageSize, onPageChange } : { controlledPaging: false as const, pageSize })}
        resetKey={JSON.stringify([kind, query, status])}
        emptyText={(query.trim() || status !== "all") && !error ? <FilteredListEmpty
          subject="资料" shortHint compact={mobile} clearLabel={mobile ? "清空搜索" : "清空筛选"} focusTarget={searchRef} onClear={() => { setQuery(""); setStatus("all"); }} /> : "暂无" + labels[kind] + "资料"}
        h5Summary={kind === "skin" ? ["name", "hero", "aliases"] : ["name", "aliases"]}
        columns={arrange(columns)} />}
    </Space>
    </div>
  </Drawer>;
}
