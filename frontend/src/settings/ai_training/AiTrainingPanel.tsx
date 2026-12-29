/** AI 找号训练目录（样本、批量评估、相似样本、学习库）的主面板。 */
import { PageLoading } from "@/shared/ui/PageLoading";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { FilteredListEmpty } from "@/shared/ui/lists/FilteredListEmpty";
import { H5Actions } from "@h5/shared/ui/H5Actions";
import { useTrainingPagination } from "./useTrainingPagination";
import { SearchField } from "@/shared/ui/filters/SearchInput";
import "./AiTrainingPanel.css";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { DesktopToolbar } from "@/shared/ui/toolbar/DesktopToolbar";
import { LibraryTransfer } from "@/settings/shared/LibraryTransfer";
import { useCallback, useRef, useState } from "react";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { TrainingLearningLibrary } from "./TrainingLearningLibrary";
import { Card, Empty, type InputRef, Space, Tabs, Typography } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { aiTrainingApi, type TrainingFeature, type TrainingLibrary as LibraryData, type TrainingSample, type TrainingStats } from "@/shared/api/aiTraining.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useSession } from "@/shared/state/session";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { ErrorBanner, HelpHint, PermissionButton, Select, StatusTag } from "@/shared/ui";
import { featureNames, feedbackNames, TrainingEditor } from "@/shared/ui/ai_training/TrainingEditor";

const manage = "option-set.ai";
const statuses = { pending: "未启用", approved: "已启用", withdrawn: "已撤回" };

function TrainingMetrics({ stats }: { stats: TrainingStats }) {
  const rate = (value: number | null) => value === null ? "—" : value + "%";
  const description = "统计本专项全部样本，含撤回记录。准确率按原始结果的人工评测计算，采纳率和纠正率以采纳与纠正合计为基数。";
  return <div className="ai-training-metrics">
    <Space wrap size="large">
      <strong><HelpHint label="样本统计" text={`全部 ${stats.total} 条`}>{description}</HelpHint></strong>
      {stats.pending > 0 && <span>未启用 {stats.pending}</span>}
      <span>已启用 {stats.approved}</span>
      <span>已撤回 {stats.withdrawn}</span>
    </Space>
    <Typography.Paragraph>
      准确率 {rate(stats.accuracy)}（{stats.accurate} / {stats.evaluated} 条人工评测）
      　采纳率 {rate(stats.adoption_rate)}（{stats.adopted} 条）　纠正率 {rate(stats.correction_rate)}（{stats.corrected} 条）
    </Typography.Paragraph>
  </div>;
}

export function AiTrainingPanel({ feature }: { feature: TrainingFeature }) {
  const { can, dataOwnerKey } = useSession();
  if (!can(manage) || (feature === "acquisition" && !can("wechat.read"))
    || ((feature === "description" || feature === "artwork") && !can("artwork.use"))) return null;
  return <TrainingLibrary key={dataOwnerKey + ":" + feature} feature={feature} />;
}

function TrainingLibrary({ feature }: { feature: TrainingFeature }) {
  const mobile = useH5Viewport();
  const load = useCallback(() => aiTrainingApi.list(feature), [feature]);
  const resource = useSettingsResource(load);
  const samples = <SampleList feature={feature} resource={resource} />;
  if (mobile || feature === "finder") return samples;
  return <Tabs className="ai-training-tabs" type="card" items={[
    { key: "samples", label: "训练样本", children: samples },
    feature === "acquisition"
      ? { key: "corrections", label: "纠正记录", children: <SampleList feature={feature} resource={resource} records="纠正记录" /> }
      : { key: "library", label: feature === "artwork" ? "样图学习库" : "描述学习库",
          children: <TrainingLearningLibrary feature={feature} /> },
    { key: "reviews", label: "评测记录", children: <SampleList feature={feature} resource={resource} records="评测记录" /> },
  ]} />;
}

function SampleList({ feature, resource, records }: {
  feature: TrainingFeature;
  resource: ReturnType<typeof useSettingsResource<LibraryData>>;
  records?: "纠正记录" | "评测记录";
}) {
  const mobile = useH5Viewport();
  const { data, error, loading, reload } = resource;
  const games = useGameReferences();
  const [edit, setEdit] = useState<TrainingSample | "create">();
  const [busy, setBusy] = useState<string>();
  const [status, setStatus] = useState("all");
  const [game, setGame] = useState(-1);
  const [query, setQuery] = useState("");
  const action = useAsyncAction();
  const session = useRequestSession(feature);
  const locked = loading || action.pending || !!edit;
  const searchRef = useRef<InputRef>(null);
  const editor = useRef<HTMLElement>(null);
  const { triggerId } = useInlineEditorFocus(mobile, edit === "create" ? "create" : edit?.id ?? null, loading || action.pending, editor);
  const filtered = (data?.items ?? []).filter(row =>
    (!records || (records === "评测记录" ? row.accurate !== null : row.feedback === "correct"))
    && (status === "all" || row.status === status) && (game === -1 || (row.game_id ?? 0) === game)
    && [row.input, row.output, row.correction].some(text => text.includes(query.trim())));
  const { rows, setPage, pager } = useTrainingPagination(filtered, records ?? "训练样本", locked, feature);
  const gameLabel = (id: number | null) => id === null ? "通用" : games.data.find(g => g.id === id)?.name ?? "原游戏不可用";
  const canClearFilters = !!data?.items.length && (!records || status !== "all" || game !== -1 || !!query);
  const emptyHint = records ? "暂无符合条件的" + records : data?.items.length ? "没有符合条件的样本" : "暂无专项样本";
  const resetFilters = () => {
    setPage(1);
    setStatus("all");
    setGame(-1);
    setQuery("");
  };
  const saved = () => {
    if (edit === "create") resetFilters();
    setEdit(undefined);
    void reload();
  };
  function run(row: TrainingSample, operation: () => Promise<TrainingSample>) {
    void action.run(async () => {
      const token = session.start();
      setBusy(row.id);
      await operation();
      if (session.isCurrent(token)) await reload();
    });
  }

  const filters = <>
    <Select aria-label="筛选样本状态" value={status} disabled={locked}
      onChange={value => { setStatus(value); setPage(1); }}
      options={[{ label: "全部状态", value: "all" }, ...Object.entries(statuses).map(([value, label]) => ({ value, label }))]} />
    <Select aria-label="筛选样本游戏" value={game} disabled={locked}
      onChange={value => { setGame(value); setPage(1); }}
      options={[{ label: "全部游戏", value: -1 }, { label: "通用", value: 0 }, ...games.data.map(g => ({ value: g.id, label: g.name }))]} />
  </>;
  const search = <SearchField ref={searchRef} className={mobile ? undefined : "ui-filter-search"}
    aria-label="搜索专项样本" placeholder="搜索输入或结果" value={query} disabled={locked}
    onChange={e => { setQuery(e.target.value); setPage(1); }} />;
  const title = featureNames[feature] + (records ?? "专项样本");
  if (loading && !data) return mobile
    ? <div role="status" aria-label="正在加载数据"><H5ListSkeleton rows={3} /></div>
    : <PageLoading />;
  return <ListCard className="settings-record-card" headingLevel={3} title={feature === "description"
    ? <HelpHint label="描述样本" text={title}>本地排版可从同游戏和通用样本学习分类顺序、行首标记与分隔符。</HelpHint>
    : title}
    extra={<Space wrap>
      <PermissionButton permission={manage} disabled={locked} onClick={() => { action.clearError(); void reload(); }}>刷新</PermissionButton>
      {!records && <PermissionButton permission={manage} type={mobile ? "default" : "primary"} id={triggerId("create")} disabled={locked} onClick={() => setEdit("create")}>新增样本</PermissionButton>}
    </Space>}>
    <div className="ui-stack ai-training-samples">
      {records ? <Typography.Text type="secondary">{records === "评测记录"
        ? "显示每条样本当前的人工评测结果。修改样本后需重新评测。"
        : "显示标为纠正的获客反馈，可对照原始结果与纠正内容。"}</Typography.Text> : <>
        <LibraryTransfer example={{ feature, game: null, input: "替换为业务情境", output: "替换为参考结果", feedback: "sample", correction: "" }}
          title={featureNames[feature] + "样本"} target={{ feature }} disabled={locked || games.loading}
          reload={() => { resetFilters(); void reload(); }}
          read={async () => (await aiTrainingApi.list(feature)).items.map(row => {
            const game = games.data.find(g => g.id === row.game_id);
            if (row.game_id !== null && !game) throw new Error("部分样本关联的游戏不可用，请先核对游戏资料");
            return { feature, game: game?.name ?? null, feedback: row.feedback, input: row.input, output: row.output,
              correction: row.correction, status: row.status, accurate: row.accurate };
          })} />
        <Typography.Text>新增或修改后立即启用并重置评测。原结果标为有误且无纠正内容时暂停引用，撤回后停止引用。</Typography.Text>
      </>}
      <ErrorBanner error={error} onRetry={locked ? undefined : reload} retrying={loading} />
      <ErrorBanner error={games.error} onRetry={games.reload} retrying={games.loading} />
      {!records && data && <TrainingMetrics stats={data.stats} />}
      {edit === "create" && <TrainingEditor editorRef={editor} permission={manage} feature={feature} feedback="sample" input="" output=""
        onCancel={() => setEdit(undefined)} onSaved={saved} />}
      {mobile ? <Space wrap>{filters}{search}</Space> : <DesktopToolbar criteria={<>{search}{filters}</>} />}
      {!loading && (mobile || !error) && data && !filtered.length && <Empty image={mobile ? undefined : Empty.PRESENTED_IMAGE_SIMPLE}
        description={canClearFilters
          ? <FilteredListEmpty subject={records ?? "样本"} shortHint clearLabel="清空筛选"
              disabled={locked} focusTarget={searchRef} onClear={resetFilters} />
          : emptyHint} />}
      {rows.map(row => {
        const pending = action.pending && busy === row.id;
        return <Card key={row.id} size="small">
          <div className="ui-stack">
            <Space wrap>
              <strong>{gameLabel(row.game_id)}</strong>
              <StatusTag status={row.status} label={statuses[row.status]} color={row.status === "approved" ? "green" : row.status === "pending" ? "orange" : "default"} />
              {row.status === "approved" && row.accurate === false && !row.correction && <Typography.Text type="warning">暂停引用，请补充纠正结果</Typography.Text>}
              <span>{feedbackNames[row.feedback]}</span>
              <span>{row.accurate === null ? "未评测" : row.accurate ? "原结果准确" : "原结果有误"}</span>
              <Typography.Text type="secondary">{row.updated_by} · {row.updated_at.replace("T", " ").slice(0, 16)}</Typography.Text>
            </Space>
            {edit && edit !== "create" && edit.id === row.id ?
              <TrainingEditor editorRef={editor} feature={feature} permission={manage} sample={edit} feedback={edit.feedback}
                input={edit.input} output={edit.output} correction={edit.correction} gameId={edit.game_id}
                onCancel={() => setEdit(undefined)} onSaved={saved} /> :
              <>
                <TrainingText label="输入" text={row.input} />
                <TrainingText label="原始结果" text={row.output} />
                {row.correction && <TrainingText label="纠正结果" text={row.correction} />}
                {!records && <H5Actions>
                  {row.status !== "approved" && <PermissionButton permission={manage} type="primary" disabled={locked} loading={pending}
                    onClick={() => run(row, () => aiTrainingApi.review(feature, row, "approved"))}>{row.status === "withdrawn" ? "恢复启用" : "启用样本"}</PermissionButton>}
                  <PermissionButton permission={manage} id={triggerId(row.id)} disabled={locked} onClick={() => { action.clearError(); setEdit(row); }}>编辑样本</PermissionButton>
                  {row.status !== "withdrawn" && <PermissionButton permission={manage} danger disabled={locked} loading={pending}
                    onClick={() => run(row, () => aiTrainingApi.review(feature, row, "withdrawn"))}>撤回样本</PermissionButton>}
                  {[true, false].map(accurate => <PermissionButton permission={manage} key={String(accurate)}
                    disabled={locked || accurate === row.accurate} loading={pending}
                    onClick={() => run(row, () => aiTrainingApi.evaluate(feature, row, accurate))}>{accurate ? "标为准确" : "标为有误"}</PermissionButton>)}
                </H5Actions>}
                {busy === row.id && <ErrorBanner error={action.error} />}
              </>}
          </div>
        </Card>;
      })}
      {pager}
    </div>
  </ListCard>;
}

function TrainingText({ label, text }: { label: string; text: string }) {
  return <Typography.Paragraph>
    <strong>{label}　</strong>
    {text.split("\n").map((line, index) => <span key={index}>{index > 0 && <br />}{line}</span>)}
  </Typography.Paragraph>;
}
