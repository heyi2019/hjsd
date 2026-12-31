import { useImagePreview } from "@/shared/hooks/useImagePreview";
import { Image, Typography } from "antd";
import { useState } from "react";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import "./WeiboPostPreview.css";

type Props = {
  copy: string;
  warning: string;
  images: string[];
  pending: boolean;
};

function PreviewText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const chars = Array.from(text);
  const fold = chars.length > 140;
  return <>
    <div className="weibo-post__text">{fold && !expanded ? chars.slice(0, 140).join("") + "…" : text}</div>
    {fold && <PermissionButton permission="weibo.use" type="link" size="small" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? "收起全文" : "展开全文"}</PermissionButton>}
  </>;
}

export function WeiboPostPreview({ copy, images, warning, pending }: Props) {
  const preview = useImagePreview();
  const single = images.length === 1;
  const grid = [2, 4].includes(images.length) ? "weibo-post__grid weibo-post__grid--pair" : "weibo-post__grid";
  return <aside className="weibo-post" aria-label="微博图文预览">
    <header className="weibo-post__header">
      <strong>微博图文预览</strong>
      <Typography.Text type="secondary">本机模拟 · 未发布</Typography.Text>
    </header>
    {warning ? <Typography.Text type="warning">{warning}</Typography.Text>
      : copy ? <PreviewText key={copy} text={copy} />
      : <Typography.Text type="secondary">生成或填写文案后，在这里查看效果。</Typography.Text>}
    {pending ? <Typography.Text type="secondary">正在拼图…</Typography.Text>
      : !images.length ? <Typography.Text type="secondary">尚未选择配图</Typography.Text>
      : <>
        <div className={single ? "weibo-post__single" : grid}>
          <Image.PreviewGroup preview={preview}>
            {images.map((src, index) => <Image key={index} src={src} width="100%" preview={{ maxScale: 32 }}
              alt={single ? "拼图预览" : `预览配图 ${index + 1}`} />)}
          </Image.PreviewGroup>
        </div>
        <Typography.Text type={images.length > 20 ? "warning" : "secondary"}>
          {images.length > 20 ? "超过 20 张，请先拼图或减少配图。" : `共 ${images.length} 张 · 点击图片查看原图`}
        </Typography.Text>
      </>}
  </aside>;
}
