import { DetailLoading } from "@/shared/ui/PageLoading";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { ListPagination } from "@/shared/ui/lists/ListPagination";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ToolPageHeader } from "@/shared/ui/ToolPageHeader";
import { PictureOutlined, FileTextOutlined, BookOutlined, AppstoreOutlined, CloudOutlined, DesktopOutlined } from "@ant-design/icons";
import { ErrorBanner, HelpHint, Select } from "@/shared/ui";
import { type ElementRef, useRef, useState } from "react";
import { FilteredListEmpty } from "@/shared/ui/lists/FilteredListEmpty";
import { Alert, Card, Empty, Segmented, Skeleton, Spin, Tabs } from "antd";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useSession } from "@/shared/state/session";
import { type Library, type Runtime } from "@/shared/api/artwork.api";
import { AssetImage, jobLabel } from "./ArtworkMedia";
import { SkinValues } from "./SkinValues";
import { ArtworkUpload } from "./ArtworkUpload";
import { DescriptionTraining } from "./DescriptionTraining";
import { ListingText } from "./ListingText";
import { ArtworkDetail } from "./ArtworkDetail";
import { artworkJobActive, useArtworkData } from "./useArtworkData";
import "./ArtworkPage.css";
import "@h5/workbench/artwork/ArtworkPage.css";

const base = "/workbench/artwork";
const tabs = [{ key: "", label: "AI作图" }, { key: "describe", label: "AI描述" }];
const libraryModes = [
  { value: "samples", label: "学习库" },
  { value: "works", label: "作品库" },
];

const runtimeRefresh = (runtime?: Runtime) => runtime?.status === "WAITING_DEVICE" ? 6000 : runtime ? 60_000 : 15_000;
const galleryRefresh = (library?: Library) => library?.items.some(item => artworkJobActive(item.status)) ? 6000 : library ? 45_000 : 15_000;

export function ArtworkPage() {
  const { can, dataOwnerKey } = useSession();
  return can("artwork.use") ? <Page key={dataOwnerKey} /> : <Navigate to="/workbench" replace />;
}

function Page() {
  const mobile = useH5Viewport();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const parts = pathname.slice(base.length + 1).split("/");
  const describe = parts[0] === "describe";
  const [tab = "", id] = describe ? parts.slice(1) : parts;
  const section = describe ? base + "/describe" : base;
  const [runtimeRetry, setRuntimeRetry] = useState(0);
  const runtime = useArtworkData<Runtime>(describe ? "/runtime?describe=true" : "/runtime", runtimeRetry, runtimeRefresh);
  const [refresh, setRefresh] = useState(0);
  const route = (key: string) => section + (key ? "/" + key : "");
  const data = runtime.data;
  const input = new URLSearchParams(search).get("input");
  const [visitedTraining, setVisitedTraining] = useState(false);
  const [lastInput, setLastInput] = useState("");
  const mode = input === "images" || input === "text" ? input : data?.mode ? "images" : "text";
  const learning = !describe && tab === "samples";
  const training = describe && tab === "samples";
  const modes = [{ value: "", label: describe ? "生成描述" : "截图作图" }, ...libraryModes];
  if (describe && !tab && input === "training") return <Navigate to={route("samples")} replace />;
  const icons = [describe ? FileTextOutlined : PictureOutlined, BookOutlined, AppstoreOutlined];
  const config = data?.mode === "LOCAL" ? "本地电脑" : "云端";
  if (!modes.some(item => item.value === tab) || (id && tab !== "works" && !learning) || (id && !/^[1-9]\d*$/.test(id))) {
    return <Navigate to={base} replace />;
  }
  const parent = id ? route(tab) + search : "/workbench";
  const parentLabel = !id ? "工作台" : learning ? "学习库" : "作品库";
  const navigation = <>
    <Segmented block={mobile} className="art-mode" aria-label={describe ? "AI描述功能" : "AI作图功能"}
      value={tab} options={mobile ? modes : modes.map((item, index) => {
        const Icon = icons[index];
        return { ...item, icon: <Icon aria-hidden /> };
      })} onChange={value => {
        if (describe && (training || value === "samples")) setVisitedTraining(true);
        if (describe && !tab) setLastInput(mode);
        navigate(route(value) + (describe && !value && lastInput ? "?input=" + lastInput : ""));
      }} />
    {describe && !tab && <Segmented className={mobile ? undefined : "art-source"} aria-label="描述来源" value={mode}
      options={[{ label: "文字输入", value: "text" }, { label: "图片提炼", value: "images" }]}
      onChange={value => navigate(section + "?input=" + value, { replace: true })} />}
  </>;
  return <section className="art-page ui-stack">
    <ToolPageHeader title="AI 创作" parent={parent} parentLabel={parentLabel} />
    <Tabs activeKey={describe ? "describe" : ""} items={tabs} onChange={key => navigate(key ? base + "/describe" : base)} />
    {runtime.error && <ErrorBanner error={{ message: runtime.error }} retryPermission="artwork.use"
      retryText="重新加载模型配置" onRetry={() => setRuntimeRetry(value => value + 1)} />}
    {!id && (mobile ? navigation : <div className="art-navigation">{navigation}</div>)}
    {!id && (describe || tab !== "works") && <div hidden={describe && (!!tab || mode !== "images")}><Card title={learning ? "王者荣耀 · 上传样图" : describe ? <><HelpHint label="图片" text="图片">多张清单按上传顺序提取，可在作品详情校对原文。</HelpHint></> : <><HelpHint label="账号截图" text="王者荣耀 · 账号截图">生成图片时同步附上可编辑的账号描述。</HelpHint></>}>
      <div className={mobile ? "ui-stack" : "ui-stack art-input-panel"}>
        {(!runtime.error || data) && <div className="art-model-status">
          {!data && !runtime.error && <DetailLoading compact message="正在读取模型配置…" />}
          {data && (!data.mode ? <Alert type="info" message="模型尚未配置，仍可用文字转描述或上传学习样图。" />
            : <div className={mobile ? undefined : "art-runtime"}>{!mobile && (data.mode === "LOCAL" ? <DesktopOutlined aria-hidden /> : <CloudOutlined aria-hidden />)}{config}执行{data.status === "WAITING_DEVICE" ? " · 电脑离线，任务将等待上线" : ""}。图片将发送至 {data.provider}。</div>)}
        </div>}
        {describe && <small>上传同一账号的游戏主页、皮肤截图或卖号清单图。</small>}
        <ArtworkUpload describe={describe} key={describe ? "describe" : tab} learning={learning} disabled={!learning && !data?.mode}
          onSaved={job => learning ? setRefresh(value => value + 1) : navigate(route("works") + "/" + job)} />
      </div>
    </Card></div>}
    {describe && !id && <div hidden={!!tab || mode !== "text"}><Card title="原文"><ListingText runtime={data} /></Card></div>}
    {describe && !id && (visitedTraining || training) &&
      <div hidden={!training}><DescriptionTraining /></div>}
    {learning && !id && <SkinValues />}
    {id ? <ArtworkDetail key={id} id={Number(id)} runtime={data} /> : (learning || tab === "works") && <Gallery learning={learning} describe={describe} refresh={refresh} key={pathname} />}
  </section>;
}

const GALLERY_PAGE_SIZE = 24;

function Gallery({ learning, describe, refresh }: { learning: boolean; describe: boolean; refresh: number }) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const query = new URLSearchParams(search);
  const status = query.get("status") ?? "";
  const requested = Number(query.get("page"));
  const page = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  const path = learning ? "samples?" : describe ? "jobs?kind=DESCRIBE&" : "jobs?kind=GENERATE&";
  const [retry, setRetry] = useState(0);
  const { data, error, refreshing } = useArtworkData<Library>(`/${path}status=${encodeURIComponent(status)}&offset=${(page - 1) * GALLERY_PAGE_SIZE}`, refresh + retry, galleryRefresh);
  const change = (value: string, index = 1, replace = false) =>
    navigate(pathname + "?" + new URLSearchParams({ status: value, page: String(index) }), { replace });
  const correcting = usePageCorrection(page, GALLERY_PAGE_SIZE, data?.total, next => change(status, next, true));
  const mobile = useH5Viewport();
  const statusRef = useRef<ElementRef<typeof Select>>(null);
  const subject = learning ? "学习样图" : describe ? "描述" : "作品";
  const filter = <Select ref={statusRef} className="ui-toolbar-select" aria-label="状态筛选" value={status} onChange={value => change(value)} options={[
      { value: "", label: "全部" }, { value: "PENDING", label: learning ? "待学习" : "等待中" },
      { value: "RUNNING", label: learning ? "学习中" : "处理中" }, { value: "SUCCEEDED", label: learning ? "已学习" : "已完成" },
      { value: "FAILED", label: "失败" }, ...(!learning ? [{ value: "NEEDS_INPUT", label: "待补充" }] : []),
    ]} />;
  return <>
    {mobile ? filter : <div className="art-gallery-heading">
      <strong>{learning ? "学习样图" : describe ? "描述作品" : "作图作品"}</strong>
      {data && <span>共 {data.total} 项</span>}{filter}
    </div>}
    {error ? <ErrorBanner error={{ message: error }} retryPermission="artwork.use" showIcon={false} onRetry={!mobile ? () => setRetry(n => n + 1) : undefined} />
      : !data || correcting ? (mobile ? <H5ListSkeleton rows={2} /> : <Skeleton active title={false} paragraph={{ rows: 3 }} />) : <>
      {refreshing && <Spin size="small" aria-label="正在刷新作品列表" />}
      {!data.items.length && <Empty image={mobile ? undefined : Empty.PRESENTED_IMAGE_SIMPLE}
        description={!mobile && status
          ? <FilteredListEmpty subject={subject} clearLabel="清空筛选" focusTarget={statusRef} onClear={() => change("", 1)} />
          : "暂无匹配的" + subject} />}
      <div className="art-gallery">{data.items.map(item => <Link key={item.id} to={pathname + "/" + item.id + search}>
        {describe ? <>
          <strong>{item.preview_id ? "图片提炼" : "文字转描述"} · #{item.id}</strong>
          {item.description_preview && <span className="art-description-preview">{item.description_preview}</span>}
        </> : item.preview_id && <AssetImage id={item.preview_id} preview />}
        <strong>{jobLabel(item)}</strong>
        <small>{item.created_by} · {item.created_at.slice(0,16).replace("T"," ")}</small>
      </Link>)}</div>
      <ListPagination aria-label={subject + "分页"} hideOnSinglePage={!mobile} current={page} total={data.total} pageSize={GALLERY_PAGE_SIZE} showSizeChanger={false} onChange={value => change(status, value)} />
    </>}
  </>;
}
