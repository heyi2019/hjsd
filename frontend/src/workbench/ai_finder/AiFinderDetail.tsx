import { useImagePreview } from "@/shared/hooks/useImagePreview";
import { DetailLoading } from "@/shared/ui/PageLoading";
import { Descriptions, Image, Typography } from "antd";
import { useEffect, useState } from "react";
import { aiFinderApi, type AiFinderDetail as Detail, type AiFinderItem } from "@/shared/api/aiFinder.api";
import { normalizeError } from "@/shared/api/client";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { ErrorBanner } from "@/shared/ui";
import "@h5/workbench/ai_finder/H5AiFinderDetail.css";

// 横屏手机也沿用两列，避免 Ant Design 从 md 起默认切到三列。
const mobileColumns = { xs: 1, sm: 2, md: 2, lg: 2, xl: 2, xxl: 2 };

/** 账号详情：在结果卡片内就地展开，避免嵌套 Modal，也免于跳站外。 */
export function AiFinderDetail({ item, fullscreen = false, mobile = false, onVerified }: {
  item: AiFinderItem;
  fullscreen?: boolean;
  mobile?: boolean;
  onVerified: (detail: Detail) => void;
}) {
  const preview = useImagePreview();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<ReturnType<typeof normalizeError> | null>(null);
  const [loading, setLoading] = useState(true);

  const session = useRequestSession(item);
  useEffect(() => {
    const token = session.start();
    setLoading(true);
    setError(null);
    aiFinderApi.detail(item.id, {
      matched_conditions: item.matched_conditions,
      missed_conditions: item.missed_conditions,
      unverified_conditions: item.unverified_conditions ?? [],
    })
      .then((data) => {
        if (!session.isCurrent(token)) return;
        setDetail(data);
        onVerified(data);
      })
      .catch((reason: unknown) => { if (session.isCurrent(token)) setError(normalizeError(reason)); })
      .finally(() => { if (session.isCurrent(token)) setLoading(false); });
  }, [item, session, onVerified]);

  if (loading) return <DetailLoading message="正在读取账号详情…" />;
  if (error) return <ErrorBanner error={error} />;
  if (!detail) return null;

  return (
    <div className={mobile ? "ai-finder__detail-panel h5-detail-panel" : "ai-finder__detail-panel"}>
      <Descriptions size="small" column={mobile ? mobileColumns : fullscreen ? 4 : 2} bordered={!mobile} colon={!mobile}>
        <Descriptions.Item label="游戏">{detail.game || "-"}</Descriptions.Item>
        <Descriptions.Item label="区服">{detail.area} {detail.server}</Descriptions.Item>
        <Descriptions.Item label="价格">¥{detail.price}</Descriptions.Item>
        <Descriptions.Item label="状态">{detail.status || "-"}</Descriptions.Item>
        {detail.collections?.map((group) => (
          <Descriptions.Item key={group.name} label={group.name + "图鉴"}>
            {group.owned} / {group.total}（{group.complete === null ? "与商品资料不一致，待核实" : group.complete ? "已集齐" : "未集齐"}）
          </Descriptions.Item>
        ))}
        {detail.properties.map((pair) => (
          <Descriptions.Item key={`p-${pair.name}`} label={pair.name}>{pair.value}</Descriptions.Item>
        ))}
        {detail.safety.map((pair) => (
          <Descriptions.Item key={`s-${pair.name}`} label={pair.name}>{pair.value}</Descriptions.Item>
        ))}
        {detail.listed_at && <Descriptions.Item label="上架时间" span={mobile ? "filled" : fullscreen ? 4 : 2}>{detail.listed_at}</Descriptions.Item>}
      </Descriptions>
      {detail.description && (
        <Typography.Paragraph type="secondary" className="ai-finder__detail-desc">{detail.description}</Typography.Paragraph>
      )}
      {detail.screenshots.length > 0 && (
        <Image.PreviewGroup preview={preview}>
          <div className="ai-finder__shots">
            {detail.screenshots.map((url, index) => (
              <Image key={`${url}-${index}`} src={url} width={80} height={80} className="ai-finder__shot" />
            ))}
          </div>
        </Image.PreviewGroup>
      )}
      <a href={detail.source_url} target="_blank" rel="noopener noreferrer">前往选号站下单 →</a>
    </div>
  );
}
