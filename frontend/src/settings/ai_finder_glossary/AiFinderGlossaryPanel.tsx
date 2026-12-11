import { Card, Checkbox, Form, Input, Space, Typography } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import { aiFinderApi, type AiFinderGlossaryCandidate, type AiFinderGlossaryEntry } from "../../shared/api/aiFinder.api";
import { getBackendVersion } from "../../shared/api/client";
import type { GameTypeOption } from "../../shared/api/types/org";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useGameReferences } from "../../shared/hooks/useGameReferences";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { ConfirmButton, DataTable, ErrorBanner, HelpHint, PermissionButton, Select } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import projectVersion from "../../../../VERSION?raw";
import "./AiFinderGlossaryPanel.css";

type Row = AiFinderGlossaryEntry & { key: string };
type Draft = AiFinderGlossaryEntry;
const EMPTY_DRAFT: Draft = { alias: "", canonical: "", game: "", type: "item", hero: "" };
const TYPE_OPTIONS = [
  { value: "game", label: "游戏" },
  { value: "hero", label: "英雄" },
  { value: "skin", label: "皮肤" },
  { value: "item", label: "道具" },
];
const ALL_GAMES = "__all__";
const ALL_TYPES = "__all__";
const ALL_SUBJECT = "__all_subject__";
const ALL_SKIN = "__all_skin__";

function toRows(entries: AiFinderGlossaryEntry[]): Row[] {
  return entries.map((entry, index) => ({
    ...entry, hero: entry.hero ?? "", key: `${entry.alias}-${index}`,
  }));
}

/** 二级选项内部值：type|canonical；canonical 中出现 | 时仍按首段解析。 */
function subjectValue(type: string, canonical: string) {
  return `${type}|${canonical}`;
}
function parseSubject(value: string): { type: string; canonical: string } | null {
  if (value === ALL_SUBJECT) return null;
  const cut = value.indexOf("|");
  if (cut < 0) return null;
  return { type: value.slice(0, cut), canonical: value.slice(cut + 1) };
}

export function AiFinderGlossaryPanel() {
  const load = useCallback(() => aiFinderApi.glossary.get(), []);
  const { data, loading, error, reload } = useSettingsResource(load);
  const { data: games } = useGameReferences();
  const write = useAsyncAction();
  const supplement = useAsyncAction();
  const session = useRequestSession("ai-finder-glossary");
  const [form] = Form.useForm<Draft>();
  const watchedType = Form.useWatch("type", form);
  const [rows, setRows] = useState<Row[]>([]);
  const [gameFilter, setGameFilter] = useState<string>(ALL_GAMES);
  const [typeFilter, setTypeFilter] = useState<string>(ALL_TYPES);
  const [subjectFilter, setSubjectFilter] = useState<string>(ALL_SUBJECT);
  const [skinFilter, setSkinFilter] = useState<string>(ALL_SKIN);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<AiFinderGlossaryCandidate[]>([]);
  const [preview, setPreview] = useState<{ game: string; scope: "subject" | "skin"; hero: string; entries: AiFinderGlossaryEntry[] } | null>(null);
  const [selectedPreview, setSelectedPreview] = useState<string[]>([]);
  const loadCandidates = useCallback(() => aiFinderApi.glossary.candidates.list(), []);

  useEffect(() => { if (data) setRows(toRows(data)); }, [data]);
  useEffect(() => {
    void loadCandidates().then(setCandidates).catch(() => undefined);
  }, [loadCandidates]);

  const gameOptions = useMemo(() => [
    { value: ALL_GAMES, label: "全部游戏" },
    { value: "", label: "通用（不限游戏）" },
    ...games.map((game: GameTypeOption) => ({ value: game.name, label: game.name })),
  ], [games]);

  // 一级选中具体游戏后才解锁二级（英雄/道具）；通用词无游戏归属，不参与二级。
  const specificGame = gameFilter !== ALL_GAMES && gameFilter !== "";
  const gameScopedRows = useMemo(
    () => rows.filter((row) => gameFilter === ALL_GAMES || row.game === gameFilter),
    [rows, gameFilter],
  );

  // 二级：英雄与道具同级，选项取该游戏下的英雄/道具标准词，去重后带类型标签。
  const subjectOptions = useMemo(() => {
    const seen = new Set<string>();
    return gameScopedRows
      .filter((row) => row.type === "hero" || row.type === "item")
      .filter((row) => {
        const value = subjectValue(row.type, row.canonical);
        if (seen.has(value)) return false;
        seen.add(value);
        return true;
      })
      .map((row) => ({
        value: subjectValue(row.type, row.canonical),
        label: `${TYPE_OPTIONS.find((item) => item.value === row.type)?.label ?? row.type}·${row.canonical}`,
      }));
  }, [gameScopedRows]);

  const selectedSubject = useMemo(() => parseSubject(subjectFilter), [subjectFilter]);
  // 三级皮肤仅在选择「英雄」后解锁；选项为该英雄名下皮肤标准词。
  const heroSelected = selectedSubject?.type === "hero" ? selectedSubject.canonical : null;
  const skinOptions = useMemo(() => {
    if (!heroSelected) return [];
    const seen = new Set<string>();
    return gameScopedRows
      .filter((row) => row.type === "skin" && row.hero === heroSelected)
      .filter((row) => {
        if (seen.has(row.canonical)) return false;
        seen.add(row.canonical);
        return true;
      })
      .map((row) => ({ value: row.canonical, label: row.canonical }));
  }, [gameScopedRows, heroSelected]);

  const visibleRows = useMemo(() => rows.filter((row) => {
    if (!(gameFilter === ALL_GAMES || row.game === gameFilter)) return false;
    if (!(typeFilter === ALL_TYPES || row.type === typeFilter)) return false;
    if (selectedSubject) {
      const isSelf = row.type === selectedSubject.type && row.canonical === selectedSubject.canonical;
      const isHeroSkin = !!(heroSelected && row.type === "skin" && row.hero === heroSelected);
      if (!isSelf && !isHeroSkin) return false;
    }
    if (skinFilter !== ALL_SKIN && !(row.type === "skin" && row.canonical === skinFilter)) return false;
    return true;
  }), [rows, gameFilter, typeFilter, selectedSubject, heroSelected, skinFilter]);

  const canManage = !loading && !error && !write.pending;

  const onGameChange = (value: string) => {
    if (supplement.isPending() || write.isPending()) return;
    setPreview(null);
    setSelectedPreview([]);
    setGameFilter(value);
    setSubjectFilter(ALL_SUBJECT);
    setSkinFilter(ALL_SKIN);
  };
  const onSubjectChange = (value: string) => {
    if (supplement.isPending() || write.isPending()) return;
    setPreview(null);
    setSelectedPreview([]);
    setSubjectFilter(value);
    setSkinFilter(ALL_SKIN);
  };

  const runSupplement = async () => {
    if (write.isPending() || supplement.isPending() || !!draft) return;
    if (!specificGame) {
      appMessage.warning("请先在上方选择具体游戏，再让 AI 补充训练词");
      return;
    }
    // 按筛选层级决定生成范围：选了英雄→补该英雄的皮肤；只选游戏→补英雄+道具。
    const scope = heroSelected ? "skin" : "subject";
    const hero = heroSelected ?? "";
    const token = session.start();
    setPreview(null);
    setSelectedPreview([]);
    await supplement.run(async () => {
      const serverVersion = await getBackendVersion();
      if (!session.isCurrent(token)) return;
      if (serverVersion.trim() !== projectVersion.trim()) {
        throw new Error("系统已更新，请保存当前操作并刷新页面后重试");
      }
      const result = await aiFinderApi.glossary.supplement(gameFilter, scope, hero);
      if (!session.isCurrent(token)) return;
      const target = scope === "skin" ? `${hero}的皮肤` : "英雄/道具";
      setSelectedPreview([]);
      setPreview({ game: gameFilter, scope, hero, entries: result.proposed });
      appMessage.success(`AI 已生成${target}候选 ${result.proposed.length} 条，跳过 ${result.skipped} 条重复/无效词，请核对后选择`);
    });
  };

  const confirmPreview = async () => {
    if (!preview || write.isPending() || supplement.isPending() || !selectedPreview.length) return;
    const token = session.start();
    const selected = preview.entries.filter((item) => selectedPreview.includes(item.alias));
    await write.run(async () => {
      const result = await aiFinderApi.glossary.confirmSupplement(preview.game, preview.scope, preview.hero, selected);
      if (!session.isCurrent(token)) return;
      setRows(toRows(result.entries));
      setPreview(null); setSelectedPreview([]);
      appMessage.success(`已加入 ${result.added} 条，跳过 ${result.skipped} 条重复/无效词`);
    });
  };

  const persist = async (next: Row[]) => {
    if (write.isPending()) return;
    const token = session.start();
    await write.run(async () => {
      const saved = await aiFinderApi.glossary.save(next.map(({ alias, canonical, game, type, hero }) => (
        { alias, canonical, game, type, hero }
      )));
      if (!session.isCurrent(token)) return;
      setRows(toRows(saved));
      setDraft(null);
      setEditingKey(null);
      appMessage.success("简称库已保存，找号下次搜索即生效");
    });
  };

  const submitDraft = (values: Draft) => {
    const entry: Draft = {
      alias: values.alias.trim(), canonical: values.canonical.trim(),
      game: values.game?.trim() ?? "", type: values.type || "item",
      hero: values.type === "skin" ? (values.hero?.trim() ?? "") : "",
    };
    const skinOwnership = entry.type === "skin" && !!entry.hero;
    if (!entry.alias || !entry.canonical || (entry.alias === entry.canonical && !skinOwnership)) {
      appMessage.warning("简称和标准词不能为空且不能相同（皮肤填写所属英雄时可同名）");
      return;
    }
    const rest = editingKey ? rows.filter((row) => row.key !== editingKey) : rows;
    if (rest.some((row) => row.alias.trim().toLowerCase() === entry.alias.toLowerCase() &&
      (!row.game.trim() || !entry.game || row.game.trim().toLowerCase() === entry.game.toLowerCase()))) {
      appMessage.warning(`简称重复或与通用词冲突：${entry.alias}`);
      return;
    }
    void persist([...rest, { ...entry, key: `new-${entry.alias}-${Date.now()}` }]);
  };

  const remove = (key: string) => persist(rows.filter((row) => row.key !== key));

  const acceptCandidate = async (candidate: AiFinderGlossaryCandidate) => {
    if (write.isPending()) return;
    const token = session.start();
    await write.run(async () => {
      const saved = await aiFinderApi.glossary.candidates.accept({
        alias: candidate.alias, game: candidate.game,
      });
      if (!session.isCurrent(token)) return;
      setRows(toRows(saved));
      setCandidates((list) => list.filter((item) =>
        !(item.alias === candidate.alias && item.game === candidate.game)));
      appMessage.success("已采纳为训练样本，下次搜索即生效");
    });
  };

  const dismissCandidate = async (candidate: AiFinderGlossaryCandidate) => {
    if (write.isPending()) return;
    const token = session.start();
    await write.run(async () => {
      const remaining = await aiFinderApi.glossary.candidates.dismiss({
        alias: candidate.alias, game: candidate.game,
      });
      if (session.isCurrent(token)) setCandidates(remaining);
    });
  };

  const openDraft = (next: Draft | null, key: string | null) => {
    setEditingKey(key);
    setDraft(next);
    // Form 以 key 区分实例、initialValues 注入初值；useWatch 只读不写，无需手动 setFieldsValue。
  };

  return <Card className="glass" title={<h3 className="ui-card-heading">找号模型训练<HelpHint label="找号模型训练">训练样本按「游戏 → 英雄/道具 → 皮肤」分级配置。皮肤归属到所属英雄；样本会在解析阶段指导 AI，并在匹配阶段自动展开为同义词。通用样本对所有游戏生效。</HelpHint></h3>} extra={
    <Space>
      <PermissionButton permission="option-set.manage" loading={supplement.pending}
        disabled={!canManage || !!draft || write.pending}
        title={heroSelected ? `补充「${heroSelected}」的皮肤` : "补充英雄与道具"}
        onClick={() => void runSupplement()}>AI 补充</PermissionButton>
      <PermissionButton permission="option-set.manage" disabled={!canManage || !!draft || supplement.pending}
        onClick={() => openDraft({ ...EMPTY_DRAFT }, null)}>新增训练词</PermissionButton>
    </Space>
  }>
    <Space direction="vertical" size="middle" className="ai-glossary">
      <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />
      <ErrorBanner error={write.error} />
      <ErrorBanner error={supplement.error} />
      {preview && <div className="ai-glossary__candidates">
        <Typography.Text strong>AI 补充预览：{preview.game}{preview.hero ? ` · ${preview.hero}的皮肤` : " · 英雄/道具"}</Typography.Text>
        <Typography.Text>请逐项核对并勾选，确认后才会生效。</Typography.Text>
        {preview.entries.map((item) => <Checkbox key={item.alias} checked={selectedPreview.includes(item.alias)} disabled={write.pending || supplement.pending} onChange={(event) => setSelectedPreview((items) => event.target.checked ? [...items, item.alias] : items.filter((alias) => alias !== item.alias))}>{item.alias} → {item.canonical}{item.hero ? `（${item.hero}）` : ""}</Checkbox>)}
        <Space wrap><PermissionButton permission="option-set.manage" disabled={!selectedPreview.length || supplement.pending} loading={write.pending} onClick={() => void confirmPreview()}>确认加入选中词条</PermissionButton><PermissionButton permission="option-set.manage" disabled={write.pending || supplement.pending} onClick={() => { setPreview(null); setSelectedPreview([]); }}>取消预览</PermissionButton></Space>
      </div>}
      {candidates.length > 0 && (
        <div className="ai-glossary__candidates">
          <Typography.Text strong>AI 学到的新样本（{candidates.length}）</Typography.Text>
          {candidates.map((item) => (
            <div className="ai-glossary__candidate" key={`${item.alias}-${item.game}`}>
              <Typography.Text>{item.alias} → {item.canonical}（{item.game || "通用"}，命中 {item.hits} 次）</Typography.Text>
              <Space wrap>
                <PermissionButton permission="option-set.manage" type="link" disabled={write.pending}
                  onClick={() => void acceptCandidate(item)}>采纳</PermissionButton>
                <PermissionButton permission="option-set.manage" type="link" danger disabled={write.pending}
                  onClick={() => void dismissCandidate(item)}>忽略</PermissionButton>
              </Space>
            </div>
          ))}
        </div>
      )}
      <div className="ai-glossary__filter">
        <Select className="ai-glossary__game-filter" value={gameFilter} onChange={onGameChange} disabled={supplement.pending || write.pending}
          options={gameOptions} aria-label="按游戏类型筛选" />
        <Select className="ai-glossary__subject-filter" value={subjectFilter} onChange={onSubjectChange}
          disabled={!specificGame || supplement.pending || write.pending} options={[{ value: ALL_SUBJECT, label: "全部英雄/道具" }, ...subjectOptions]}
          aria-label="按英雄或道具筛选" />
        <Select className="ai-glossary__skin-filter" value={skinFilter} onChange={setSkinFilter}
          disabled={!heroSelected} options={[{ value: ALL_SKIN, label: "全部皮肤" }, ...skinOptions]}
          aria-label="按皮肤筛选" />
        <Select className="ai-glossary__type-filter" value={typeFilter} onChange={setTypeFilter}
          options={[{ value: ALL_TYPES, label: "全部分组" }, ...TYPE_OPTIONS]} aria-label="按分组筛选" />
        <Typography.Text type="secondary">共 {visibleRows.length} 条</Typography.Text>
      </div>

      {draft && <Form key={editingKey ?? "new"} className="ai-glossary__form" form={form} layout="inline"
        initialValues={draft} onFinish={submitDraft} disabled={write.pending}>
        <Form.Item label="训练词" name="alias" rules={[{ required: true, message: "请输入训练词" }]}>
          <Input placeholder="训练词，如：瑶瑶" aria-label="训练词" />
        </Form.Item>
        <Form.Item label="标准词" name="canonical" rules={[{ required: true, message: "请输入标准词" }]}>
          <Input placeholder="标准词，如：瑶" aria-label="标准词" />
        </Form.Item>
        <Form.Item label="游戏类型" name="game">
          <Select className="ai-glossary__draft-game" options={gameOptions.filter((option) => option.value !== ALL_GAMES)}
            placeholder="游戏类型" aria-label="游戏类型" />
        </Form.Item>
        <Form.Item label="分组" name="type">
          <Select className="ai-glossary__draft-type" options={TYPE_OPTIONS} aria-label="分组" />
        </Form.Item>
        {watchedType === "skin" && <Form.Item label="所属英雄" name="hero">
          <Input className="ai-glossary__draft-hero" placeholder="所属英雄，如：瑶" aria-label="所属英雄" />
        </Form.Item>}
        <Form.Item>
          <Space>
            <PermissionButton permission="option-set.manage" type="primary" htmlType="submit" loading={write.pending}>保存</PermissionButton>
            <PermissionButton permission="option-set.manage" disabled={write.pending}
              onClick={() => { openDraft(null, null); write.clearError(); }}>取消</PermissionButton>
          </Space>
        </Form.Item>
      </Form>}

      <DataTable<Row>
        rows={visibleRows}
        columns={[
          { title: "训练词", dataIndex: "alias", width: 140 },
          { title: "标准词", dataIndex: "canonical", width: 180 },
          { title: "游戏类型", dataIndex: "game", width: 160, render: (value: string) => value || "通用" },
          { title: "分组", dataIndex: "type", width: 100, render: (value: string) => TYPE_OPTIONS.find((item) => item.value === value)?.label ?? (value === "term" ? "通用词" : value) },
          { title: "所属英雄", dataIndex: "hero", width: 120, render: (value: string) => value || "-" },
          {
            title: "操作", key: "actions", width: 180,
            render: (_, row) => <Space>
              <PermissionButton permission="option-set.manage" type="link" disabled={!canManage || !!draft}
                onClick={() => openDraft({ alias: row.alias, canonical: row.canonical, game: row.game, type: row.type, hero: row.hero }, row.key)}>编辑</PermissionButton>
              <ConfirmButton permission="option-set.manage" type="link" danger disabled={!canManage || !!draft}
                title="删除训练词" description={`删除后，“${row.alias}”将不再用于找号识别。`}
                okText="确认删除" onConfirm={() => remove(row.key)}>删除</ConfirmButton>
            </Space>,
          },
        ]}
        rowKey="key"
        h5Summary={["alias", "canonical", "type", "actions"]}
        page={1}
        pageSize={10}
        total={visibleRows.length}
        onPageChange={() => undefined}
        resetKey={`${gameFilter}-${typeFilter}-${subjectFilter}-${skinFilter}`}
        ariaLabel="找号模型训练列表"
        emptyText="暂无训练词，点击右上角新增"
      />
    </Space>
  </Card>;
}
