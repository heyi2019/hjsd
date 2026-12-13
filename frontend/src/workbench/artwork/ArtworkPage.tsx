import { Select } from "@/shared/ui";
import { useState } from "react";
import { Alert, Card, Empty, Pagination, Spin, Tabs } from "antd";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useSession } from "@/shared/state/session";
import { type Library, type Runtime } from "@/shared/api/artwork.api";
import { AssetImage, jobLabel } from "./ArtworkMedia";
import { SkinValues } from "./SkinValues";
import { ArtworkUpload } from "./ArtworkUpload";
import { ArtworkDetail } from "./ArtworkDetail";
import { useArtworkData } from "./useArtworkData";
import "./ArtworkPage.css";
import "@h5/workbench/artwork/ArtworkPage.css";

const base = "/workbench/artwork";
const tabs = [{ key: "", label: "智能作图" }, { key: "samples", label: "学习库" }, { key: "works", label: "作品库" }];

export function ArtworkPage() {
  const { can, dataOwnerKey } = useSession();
  return can("artwork.use") ? <Page key={dataOwnerKey} /> : <Navigate to="/workbench" replace />;
}

function Page() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const [tab = "", id] = pathname.slice(base.length + 1).split("/");
  const runtime = useArtworkData<Runtime>("/runtime", 0, true);
  const [refresh, setRefresh] = useState(0);
  const route = (key: string) => base + (key ? "/" + key : "");
  const data = runtime.data;
  const learning = tab === "samples";
  const config = data?.mode === "LOCAL" ? "本地电脑" : "云端";
  if (!tabs.some(item => item.key === tab) || (id && !/^[1-9]\d*$/.test(id))) {
    return <Navigate to={base} replace />;
  }
  return <section className="art-page ui-stack">
    <Link to={id ? route(tab) + search : "/workbench"}>‹ 返回{!id ? "工作台" : learning ? "学习库" : "作品库"}</Link>
    <h2>AI作图</h2>
    <Tabs activeKey={tab} items={tabs} onChange={key => navigate(route(key))} />
    {runtime.error && <Alert type="error" message={runtime.error} />}
    {!id && tab !== "works" && <Card title={learning ? "王者荣耀 · 上传样图" : "王者荣耀 · 账号截图"}>
      <div className="ui-stack">
        {data && (!data.mode ? <Alert type="info" message="模型尚未配置，可先上传学习样图。配置后自动安排学习。" />
          : <div>{config}执行{data.status === "WAITING_DEVICE" ? " · 电脑离线，任务将等待上线" : ""}。图片将发送至 {data.provider}。</div>)}
        <ArtworkUpload key={tab} learning={learning} disabled={!learning && !data?.mode}
          onSaved={job => learning ? setRefresh(value => value + 1) : navigate(base + "/works/" + job)} />
      </div>
    </Card>}
    {learning && !id && <SkinValues />}
    {id ? <ArtworkDetail key={id} id={Number(id)} /> : tab && <Gallery learning={learning} refresh={refresh} key={tab} />}
  </section>;
}

function Gallery({ learning, refresh }: { learning: boolean; refresh: number }) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const query = new URLSearchParams(search);
  const status = query.get("status") ?? "";
  const page = Math.max(1, Number(query.get("page")) || 1);
  const path = learning ? "samples" : "jobs";
  const { data, error } = useArtworkData<Library>(`/${path}?status=${encodeURIComponent(status)}&offset=${(page - 1) * 24}`, refresh, true);
  const change = (value: string, index = 1) => navigate(pathname + "?" + new URLSearchParams({ status: value, page: String(index) }));
  return <>
    <Select aria-label="状态筛选" value={status} onChange={value => change(value)} options={[
      { value: "", label: "全部" }, { value: "PENDING", label: learning ? "待学习" : "等待中" },
      { value: "RUNNING", label: learning ? "学习中" : "处理中" }, { value: "SUCCEEDED", label: learning ? "已学习" : "已完成" },
      { value: "FAILED", label: "失败" }, ...(!learning ? [{ value: "NEEDS_INPUT", label: "待补充" }] : []),
    ]} />
    {error ? <Alert type="error" message={error} /> : !data ? <Spin /> : <>
      {!data.items.length && <Empty description={learning ? "暂无匹配的学习样图" : "暂无匹配的作品"} />}
      <div className="art-gallery">{data.items.map(item => <Link key={item.id} to={pathname + "/" + item.id + search}>
        <AssetImage id={item.preview_id} preview />
        <strong>{jobLabel(item)}</strong>
        <small>{item.created_by} · {item.created_at.slice(0,16).replace("T"," ")}</small>
      </Link>)}</div>
      <Pagination current={page} total={data.total} pageSize={24} showSizeChanger={false} onChange={value => change(status, value)} />
    </>}
  </>;
}
