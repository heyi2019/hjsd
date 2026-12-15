import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { Card, Empty, Skeleton, Space, Typography } from "antd";
import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { artworkRead, type DescriptionSample, type Detail, type Library } from "@/shared/api/artwork.api";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { ErrorBanner, PermissionButton, Select } from "@/shared/ui";
import { AssetImage, jobLabel } from "@/workbench/artwork/ArtworkMedia";
import { useTrainingPage } from "./useTrainingPagination";

function Techniques({ id }: { id: number }) {
  const load = useCallback(() => artworkRead<Detail>("/jobs/" + id), [id]);
  const { data, loading, error, reload } = useSettingsResource(load);
  if (error) return <ErrorBanner error={error} onRetry={reload} retrying={loading} />;
  if (!data) return <Skeleton active title={false} paragraph={{ rows: 1 }} />;
  const techniques = data.result.techniques;
  return <div>{techniques?.length ? techniques.map((text, index) => <p key={index}>{text}</p>) : "暂无学习技巧"}</div>;
}

function LearningImage({ item }: { item: Library["items"][number] }) {
  const [open, setOpen] = useState(false);
  return <article className="training-image">
    {item.preview_id && <AssetImage id={item.preview_id} preview />}
    <strong>#{item.id} · {jobLabel(item)}</strong>
    <Typography.Text type="secondary">{item.created_by} · {item.created_at.slice(0, 16).replace("T", " ")}</Typography.Text>
    {item.status === "SUCCEEDED" && <H5Disclosure summary="布局与裁剪技巧" onOpenChange={setOpen}>
      {open && <Techniques id={item.id} />}
    </H5Disclosure>}
  </article>;
}

export function TrainingLearningLibrary({ feature }: { feature: "artwork" | "description" }) {
  const images = feature === "artwork";
  const title = images ? "样图学习库" : "描述学习库";
  const [status, setStatus] = useState("");
  const { pageSize, offset, renderPager, setPage } = useTrainingPage(feature, title, false);
  const load = useCallback(async () => {
    const query = `offset=${offset}&limit=${pageSize}`;
    if (images) {
      const result = await artworkRead<Library>(`/samples?status=${encodeURIComponent(status)}&${query}`);
      return { ...result, images: true as const };
    }
    const result = await artworkRead<{ items: DescriptionSample[]; total: number }>("/description-training?" + query);
    return { ...result, images: false as const };
  }, [images, offset, pageSize, status]);
  const { data, error, loading, reload } = useSettingsResource(load);
  return <Card className="glass" title={<h3 className="ui-card-heading">{title}</h3>}
    extra={<Space wrap>
      <PermissionButton permission="artwork.use" disabled={loading} onClick={reload}>刷新</PermissionButton>
      <Link to={images ? "/workbench/artwork/samples" : "/workbench/artwork/describe/samples"}>管理学习库</Link>
    </Space>}>
    <div className="ui-stack ai-training-samples">
      {images && <Space wrap><Select aria-label="样图学习状态" value={status} className="ui-toolbar-select"
        onChange={value => { setStatus(value); setPage(1); }}
        options={[{ value: "", label: "全部状态" }, { value: "PENDING", label: "待学习" },
          { value: "RUNNING", label: "学习中" }, { value: "SUCCEEDED", label: "已学习" }, { value: "FAILED", label: "失败" }]} /></Space>}
      <ErrorBanner error={error} onRetry={reload} retrying={loading} />
      {loading && <Skeleton active />}
      {data && !loading && !error && <>
        {!data.items.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={"暂无匹配的" + (images ? "样图" : "描述样本")}>
          {offset > 0 && <PermissionButton permission="artwork.use" onClick={() => setPage(1)}>返回第一页</PermissionButton>}
        </Empty>}
        {data.images ? <div className="training-image-grid">{data.items.map(item => <LearningImage key={item.id} item={item} />)}</div>
          : data.items.map(row => <Card size="small" key={row.id}>
            <strong>#{row.id} · {row.created_by} · {row.enabled ? "已启用" : "已停用"}</strong>
            <div className="training-text-pair">
              <div><strong>原文</strong><p>{row.original}</p></div>
              <div><strong>成稿</strong><p>{row.target}</p></div>
            </div>
          </Card>)}
        {renderPager(data.total)}
      </>}
    </div>
  </Card>;
}
