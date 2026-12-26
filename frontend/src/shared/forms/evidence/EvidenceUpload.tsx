import { CloseOutlined, CloudUploadOutlined, EyeOutlined, PlayCircleOutlined, PlusOutlined } from "@ant-design/icons";
import { HelpHint } from "@/shared/ui/HelpHint";
import { ConfigProvider, Image, Typography, Upload } from "antd";
import type { UploadFile } from "antd/es/upload/interface";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { H5FormCardsContext } from "@/shared/ui/modals/BusinessRegistrationForm";
import { useFileReadSignal } from "@/shared/hooks/useFileReadSignal";
import { AccountEvidenceVideo } from "./AccountEvidenceVideo";
import { evidenceAccept, isEvidenceVideo, readEvidence } from "./accountEvidence";

/** 上传控件只输出已完成读取的文件，数量、说明和金额识别由表单提供。 */
export function EvidenceUpload({ compactUpload, wideUpload, uploadHelp, value, onChange, namePrefix, onReadStatus, id, maxCount, showTiles, hints, renderSuggestions }: {
  compactUpload?: boolean;
  wideUpload?: boolean;
  uploadHelp?: boolean;
  id?: string;
  namePrefix: string;
  value?: string[];
  onChange?: (next: string[]) => void;
  onReadStatus: (message: string) => void;
  maxCount?: number;
  showTiles: boolean;
  hints: string[];
  renderSuggestions?: (images: string[] | undefined, reading: boolean) => ReactNode;
}) {
  const cards = useContext(H5FormCardsContext);
  const [preview, setPreview] = useState("");
  const [video, setVideo] = useState("");
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [readError, setReadError] = useState<{ message: string; retryable: boolean } | null>(null);
  const { componentDisabled } = ConfigProvider.useConfig();
  const purchase = Boolean(showTiles && wideUpload && !cards);
  const wide = !showTiles && wideUpload && !cards && !fileList.length;
  const beginRead = useFileReadSignal(null);

  useEffect(() => {
    setFileList((current) => {
      const currentUrls = current.map((file) => file.url).filter((url): url is string => Boolean(url));
      const nextUrls = value ?? [];
      if (currentUrls.length === nextUrls.length && currentUrls.every((url, index) => url === nextUrls[index])) {
        return current;
      }
      return nextUrls.map((url, index) => ({ uid: `${namePrefix}-${index}`, name: `${namePrefix}${index + 1}`, status: "done" as const, url }));
    });
  }, [namePrefix, value]);
  const handleChange = (next: { fileList: UploadFile[] }) => {
    const signal = beginRead();
    const files = next.fileList.slice(0, maxCount);
    setFileList(files);
    setReadError(null);
    const readingLabel = files.some(file => file.type?.startsWith("video/") || (file.url && isEvidenceVideo(file.url))) ? "凭证" : "图片";
    onReadStatus(files.length ? `${readingLabel}正在读取，请稍后提交` : "");
    const prepare = async () => {
      const ready: UploadFile[] = [];
      const urls: string[] = [];
      for (const file of files) {
        if (signal.aborted) return;
        const url = file.url ?? (file.originFileObj ? await readEvidence(file.originFileObj, signal) : undefined);
        if (!url) continue;
        urls.push(url);
        // 编码完成后仅保留表单使用的数据，释放原始文件和旧预览引用。
        ready.push({ uid: file.uid, name: file.name, type: file.type, status: "done", url });
      }
      if (signal.aborted) return;
      onReadStatus("");
      setFileList(ready);
      onChange?.(urls);
    };
    void prepare().catch((error) => {
      if (signal.aborted) return;
      const message = error instanceof RangeError ? error.message
        : files.some(file => file.type?.startsWith("video/")) ? "视频读取失败，请移除或重新选择" : "图片读取失败，请移除或重新选择";
      onReadStatus(message);
      setReadError({ message, retryable: !(error instanceof RangeError) });
    });
  };
  const canAdd = maxCount == null || fileList.length < maxCount;
  const content = (
    <>
    {(showTiles || compactUpload) && <div className="fund-proof-heading">
      <HelpHint label="凭证上传" text={<strong>{namePrefix}</strong>}>
        {hints.join("，")}
      </HelpHint>
    </div>}
    <Upload
      id={id}
      className={showTiles || compactUpload ? "fund-proof-upload" : undefined}
      listType="picture-card"
      onPreview={cards ? (file) => { if (file.url) setPreview(file.url); } : undefined}
      showUploadList={cards ? {
        showPreviewIcon: file => Boolean(file.url),
        previewIcon: <EyeOutlined aria-label="放大查看凭证" />,
        removeIcon: <span aria-label="移除凭证">移除</span>,
      } : undefined}
      accept={evidenceAccept}
      multiple
      itemRender={(node, file, _, actions) => showTiles || compactUpload ? (
        <div className="fund-proof-tile">
          <button type="button" className="fund-proof-preview" disabled={!file.url}
            onClick={() => file.url && (isEvidenceVideo(file.url) ? setVideo(file.url) : setPreview(file.url))}>
            {!file.url ? "读取中" : isEvidenceVideo(file.url) ? <><PlayCircleOutlined aria-hidden /> 播放视频</>
              : <img src={file.url} alt={"查看" + file.name} />}
            {purchase && file.url && !isEvidenceVideo(file.url) && <EyeOutlined className="purchase-preview-zoom" aria-hidden />}
          </button>
          <button type="button" className="fund-proof-remove" disabled={componentDisabled}
            aria-label={"移除" + file.name} onClick={actions.remove}><CloseOutlined /></button>
        </div>
      ) : file.url && isEvidenceVideo(file.url)
        ? <div><button type="button" onClick={() => setVideo(file.url!)}>播放视频</button>
            <button type="button" onClick={actions.remove}>移除视频</button></div> : node}
      maxCount={maxCount}
      fileList={fileList}
      beforeUpload={(file) => {
        onReadStatus(file.type.startsWith("video/") ? "凭证正在读取，请稍后提交" : "图片正在读取，请稍后提交");
        return false;
      }}
      onChange={handleChange}
    >
      {(showTiles || compactUpload) && canAdd ? <div className="fund-proof-add">{purchase || compactUpload ? <><CloudUploadOutlined />上传图片或视频</> : <><PlusOutlined />添加凭证</>}</div> : wide ? <div className="order-create-upload">
        <CloudUploadOutlined aria-hidden />
        <div><strong>上传图片或录屏</strong>{!uploadHelp && <div>{hints.join("，")}</div>}</div>
      </div> : canAdd ? <div><span aria-hidden="true">＋</span>
        <div>图片或录屏</div></div> : null}
    </Upload>
    {renderSuggestions?.(value, fileList.some(file => !file.url))}
    {!uploadHelp && !compactUpload && !showTiles && !wide && (cards
      ? <span className="h5-evidence-hints">{hints.map(text => <span key={text}>{text}</span>)}</span>
      : <Typography.Text type="secondary">{hints.join("，")}</Typography.Text>)}
    {(cards || showTiles || compactUpload) && preview && <span hidden><Image src={preview} alt="凭证图片"
      preview={{ visible: true, onVisibleChange: (visible) => { if (!visible) setPreview(""); } }} /></span>}
    {video && <AccountEvidenceVideo src={video} onClose={() => setVideo("")} />}
    {readError ? <div role="alert" className={cards ? "h5-evidence-error" : undefined}>
      <Typography.Text type="danger">{readError.message}</Typography.Text>
      {cards && readError.retryable && <button type="button" className="ui-data-retry" onClick={() => handleChange({ fileList })}>重试读取</button>}
    </div> : null}
    </>
  );
  return showTiles || compactUpload ? <div className={purchase || compactUpload ? "fund-proof purchase-proof" : "fund-proof"}>{content}</div> : content;
}
