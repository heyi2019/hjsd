import { Alert, Card, Form, Input, Space, Typography } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import { aiFinderApi, type AiFinderGlossaryCandidate, type AiFinderGlossaryEntry } from "../../shared/api/aiFinder.api";
import type { GameTypeOption } from "../../shared/api/types/org";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useGameReferences } from "../../shared/hooks/useGameReferences";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { DataTable, ErrorBanner, PermissionButton, Select } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import "./AiFinderGlossaryPanel.css";

type Row = AiFinderGlossaryEntry & { key: string };
type Draft = AiFinderGlossaryEntry;
const EMPTY_DRAFT: Draft = { alias: "", canonical: "", game: "", type: "item" };
const TYPE_OPTIONS = [
  { value: "game", label: "游戏" },
  { value: "hero", label: "英雄" },
  { value: "skin", label: "皮肤" },
  { value: "item", label: "道具" },
];
const ALL_GAMES = "__all__";
const ALL_TYPES = "__all__";

function toRows(entries: AiFinderGlossaryEntry[]): Row[] {
  return entries.map((entry, index) => ({ ...entry, key: `${entry.alias}-${index}` }));
}

export function AiFinderGlossaryPanel() {
  const load = useCallback(() => aiFinderApi.glossary.get(), []);
  const { data, loading, error, reload } = useSettingsResource(load);
  const { data: games } = useGameReferences();
  const write = useAsyncAction();
  const session = useRequestSession("ai-finder-glossary");
  const [rows, setRows] = useState<Row[]>([]);
  const [gameFilter, setGameFilter] = useState<string>(ALL_GAMES);
  const [typeFilter, setTypeFilter] = useState<string>(ALL_TYPES);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<AiFinderGlossaryCandidate[]>([]);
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

  const visibleRows = useMemo(
    () => rows.filter((row) =>
      (gameFilter === ALL_GAMES || row.game === gameFilter)
      && (typeFilter === ALL_TYPES || row.type === typeFilter)),
    [rows, gameFilter, typeFilter],
  );

  const canManage = !loading && !error && !write.pending;

  const persist = async (next: Row[]) => {
    if (write.isPending()) return;
    const token = session.start();
    await write.run(async () => {
      const saved = await aiFinderApi.glossary.save(next.map(({ alias, canonical, game, type }) => ({ alias, canonical, game, type })));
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
    };
    if (!entry.alias || !entry.canonical || entry.alias === entry.canonical) {
      appMessage.warning("简称和标准词不能为空且不能相同");
      return;
    }
    const rest = editingKey ? rows.filter((row) => row.key !== editingKey) : rows;
    if (rest.some((row) => row.alias === entry.alias)) {
      appMessage.warning(`简称重复：${entry.alias}`);
      return;
    }
    void persist([...rest, { ...entry, key: `new-${entry.alias}-${Date.now()}` }]);
  };

  const remove = (key: string) => {
    void persist(rows.filter((row) => row.key !== key));
  };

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

  return <Card className="glass" title={<h3 className="ui-card-heading">找号模型训练</h3>} loading={loading && !data} extra={
    <PermissionButton permission="option-set.manage" disabled={!canManage || !!draft} onClick={() => { setDraft({ ...EMPTY_DRAFT }); setEditingKey(null); }}>新增训练词</PermissionButton>
  }>
    <Space direction="vertical" size="middle" className="ai-glossary">
      <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />
      <ErrorBanner error={write.error} />
      <Alert type="info" showIcon message="训练样本按游戏类型配置" description="样本会在解析阶段指导 AI，并在匹配阶段自动展开为同义词。通用样本对所有游戏生效。" />
      {candidates.length > 0 && (
        <div className="ai-glossary__candidates">
          <Typography.Text strong>AI 学到的新样本（{candidates.length}）</Typography.Text>
          {candidates.map((item) => (
            <div className="ai-glossary__candidate" key={`${item.alias}-${item.game}`}>
              <Typography.Text>{item.alias} → {item.canonical}（{item.game || "通用"}，命中 {item.hits} 次）</Typography.Text>
              <Space>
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
        <Typography.Text>游戏类型：</Typography.Text>
        <Select className="ai-glossary__game-filter" value={gameFilter} onChange={setGameFilter} options={gameOptions} aria-label="按游戏类型筛选" />
        <Typography.Text>分组：</Typography.Text>
        <Select className="ai-glossary__type-filter" value={typeFilter} onChange={setTypeFilter}
          options={[{ value: ALL_TYPES, label: "全部分组" }, ...TYPE_OPTIONS]} aria-label="按分组筛选" />
        <Typography.Text type="secondary">共 {visibleRows.length} 条</Typography.Text>
      </div>

      {draft && <Form className="ai-glossary__form" layout="inline" initialValues={draft} onFinish={submitDraft} disabled={write.pending}>
        <Form.Item name="alias" rules={[{ required: true, message: "请输入训练词" }]}>
          <Input placeholder="训练词，如：瑶瑶" aria-label="训练词" />
        </Form.Item>
        <Form.Item name="canonical" rules={[{ required: true, message: "请输入标准词" }]}>
          <Input placeholder="标准词，如：瑶" aria-label="标准词" />
        </Form.Item>
        <Form.Item name="game">
          <Select className="ai-glossary__draft-game" options={gameOptions.filter((option) => option.value !== ALL_GAMES)} placeholder="游戏类型" aria-label="游戏类型" />
        </Form.Item>
        <Form.Item name="type">
          <Select className="ai-glossary__draft-type" options={TYPE_OPTIONS} aria-label="分组" />
        </Form.Item>
        <Form.Item>
          <Space>
            <PermissionButton permission="option-set.manage" type="primary" htmlType="submit" loading={write.pending}>保存</PermissionButton>
            <PermissionButton permission="option-set.manage" disabled={write.pending} onClick={() => { setDraft(null); setEditingKey(null); write.clearError(); }}>取消</PermissionButton>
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
          {
            title: "操作", key: "actions", width: 180,
            render: (_, row) => <Space>
              <PermissionButton permission="option-set.manage" type="link" disabled={!canManage || !!draft} onClick={() => { setDraft({ alias: row.alias, canonical: row.canonical, game: row.game, type: row.type }); setEditingKey(row.key); }}>编辑</PermissionButton>
              <PermissionButton permission="option-set.manage" type="link" danger disabled={!canManage || !!draft} onClick={() => remove(row.key)}>删除</PermissionButton>
            </Space>,
          },
        ]}
        rowKey="key"
        page={1}
        pageSize={10}
        total={visibleRows.length}
        onPageChange={() => undefined}
        resetKey={`${gameFilter}-${typeFilter}`}
        ariaLabel="找号模型训练列表"
        emptyText="暂无训练词，点击右上角新增"
      />
    </Space>
  </Card>;
}
