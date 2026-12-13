import { CatalogAliasPicker } from "./CatalogAliasPicker";
import { CatalogSkinPriority } from "./CatalogSkinPriority";
import { useSession } from "@/shared/state/session";
import { appMessage } from "@/shared/ui/appFeedback";
import { Drawer, Input, Space, Tabs } from "antd";
import { useEffect, useRef, useState } from "react";
import { gameCatalogApi, type CatalogEntry, type CatalogKind } from "../../../../shared/api/gameCatalog.api";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import { DataTable, ErrorBanner, PermissionButton, Select } from "../../../../shared/ui";

const labels = { hero: "英雄", skin: "皮肤", item: "道具" };

export function GameCatalogPanel({ game, close }: { game: { id: number; name: string; is_active: boolean }; close: () => void }) {
  const { can } = useSession();
  const [priority, setPriority] = useState("");
  const session = useRequestSession(game.id);
  const [rows, setRows] = useState<CatalogEntry[]>([]);
  const [kind, setKind] = useState<CatalogKind>("hero");
  const [editing, setEditing] = useState<CatalogEntry>();
  const [name, setName] = useState("");
  const [aliases, setAliases] = useState("");
  const [hero, setHero] = useState<number>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<NormalizedError | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);

  useEffect(() => {
    const token = session.start();
    gameCatalogApi.list(game.id).then(data => {
      if (session.isCurrent(token)) setRows(data);
    }).catch(reason => {
      if (session.isCurrent(token)) setError(normalizeError(reason));
    }).finally(() => {
      if (session.isCurrent(token)) setLoading(false);
    });
  }, [game.id, session]);

  function edit(row?: CatalogEntry) {
    setEditing(row);
    setName(row?.name ?? "");
    setAliases(row?.aliases.join("，") ?? "");
    setHero(row?.hero_id ?? undefined);
    setError(null);
  }

  async function save() {
    if (lock.current || loading) return;
    lock.current = true;
    const token = session.start();
    setSaving(true);
    setError(null);
    try {
      const saved = await gameCatalogApi.save(game.id, {
        id: editing?.id, revision: editing?.revision ?? 0, kind, name: name.trim(),
        aliases: aliases.split(/[,，、]/).map(a => a.trim()).filter(Boolean), hero_id: hero ?? null,
      });
      if (!session.isCurrent(token)) return;
      setRows(old => editing ? old.map(r => r.id === saved.id ? saved : r) : [saved, ...old]);
      edit();
    } catch (reason) {
      if (session.isCurrent(token)) setError(normalizeError(reason));
    } finally {
      lock.current = false;
      if (session.isCurrent(token)) setSaving(false);
    }
  }

  const heroes = new Map(rows.filter(r => r.kind === "hero").map(r => [r.id, r.name]));
  const filtered = rows.filter(r => r.kind === kind &&
    [r.name, ...r.aliases, heroes.get(r.hero_id ?? 0)].some(v => v?.toLowerCase().includes(query.trim().toLowerCase())));
  const canPrioritize = kind === "skin" && game.name === "王者荣耀" && game.is_active &&
    can("artwork.use") && can("artwork.value.manage");
  const drafting = !!editing || !!name || !!aliases || !!hero;
  return <Drawer open title={game.name + "资料库"} width={820} onClose={() => { if (!saving) close(); }}>
    <div hidden={!!priority}>
    <Space direction="vertical" className="game-catalog__body">
      <Tabs activeKey={kind} onChange={k => { setKind(k as CatalogKind); setQuery(""); edit(); }}
        items={Object.entries(labels).map(([key, label]) => ({
          key, disabled: saving, label: label + " (" + rows.filter(r => r.kind === key).length + ")",
        }))} />
      <ErrorBanner error={error} />
      {can("option-set.manage") && !loading && !error && <CatalogAliasPicker game={game.name}
        rows={rows} kind={kind} disabled={saving || drafting}
        select={entry => {
          edit(entry.existing);
          setName(entry.name);
          setHero(entry.heroId);
          setAliases([...(entry.existing?.aliases ?? []), ...entry.aliases].join("，"));
        }} />}
      <Space wrap>
        {kind === "skin" && <Select showSearch optionFilterProp="label" placeholder="所属英雄" aria-label="所属英雄"
          className="game-catalog__hero" disabled={saving} value={hero} onChange={setHero}
          options={Array.from(heroes, ([value, label]) => ({ value, label }))} />}
        <Input aria-label="标准名称" placeholder={labels[kind] + "名称"} value={name} disabled={saving}
          maxLength={100} onChange={e => setName(e.target.value)} />
        <Input aria-label="简称" placeholder="多个简称用逗号分隔" value={aliases} disabled={saving}
          onChange={e => setAliases(e.target.value)} />
        <PermissionButton permission="order-type.manage" type="primary" loading={saving}
          disabled={loading || !name.trim() || (kind === "skin" && !hero)} onClick={save}>
          {editing ? "保存修改" : "新增" + labels[kind]}
        </PermissionButton>
        {drafting && <PermissionButton permission="order-type.manage" disabled={saving} onClick={() => edit()}>取消编辑</PermissionButton>}
      </Space>
      <Input allowClear placeholder="搜索名称、简称或所属英雄" value={query} onChange={e => setQuery(e.target.value)} />
      <DataTable<CatalogEntry> rowKey="id" loading={loading} rows={filtered} page={1} pageSize={12} total={filtered.length} onPageChange={() => undefined} pagination={{ pageSize: 12, showSizeChanger: false }} emptyText="暂无匹配资料"
        columns={[
          { key: "name", title: "名称", dataIndex: "name" },
          ...(kind === "skin" ? [{ key: "hero", title: "所属英雄", render: (_: unknown, row: CatalogEntry) => heroes.get(row.hero_id!) }] : []),
          { key: "aliases", title: "简称", render: (_, row) => row.aliases.join("、") || "—" },
          { key: "edit", title: "操作", render: (_, row) => <Space wrap>
            <PermissionButton permission="order-type.manage" disabled={saving} onClick={() => edit(row)}>编辑</PermissionButton>
            {canPrioritize && row.hero_id && heroes.has(row.hero_id) &&
              <PermissionButton permission="artwork.value.manage" disabled={saving || drafting}
                aria-label={heroes.get(row.hero_id) + "·" + row.name + "展示优先级"}
                onClick={() => setPriority(heroes.get(row.hero_id!) + "·" + row.name)}>展示优先级</PermissionButton>}
          </Space> },
        ]} />
    </Space>
    </div>
    {priority && canPrioritize && <CatalogSkinPriority key={priority} name={priority} onPending={setSaving}
      back={() => setPriority("")} saved={() => { setPriority(""); appMessage.success("展示优先级已保存"); }} />}
  </Drawer>;
}
