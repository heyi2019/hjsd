import { Typography, Upload } from "antd";
import type { UploadFile } from "antd/es/upload/interface";
import { useEffect, useRef, useState } from "react";
import { CfgItem } from "@/shared/forms/configurable-field/items";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { AccountEvidenceVideo } from "./AccountEvidenceVideo";
import { evidenceAccept, isEvidenceVideo, readEvidence } from "./accountEvidence";

/** 凭证上传：受控值即 data URL 数组，最多 3 个文件。二次验证、钱包实名注销与业务凭证共用。 */
function EvidenceUpload({ value, onChange, namePrefix, onReadStatus, id }: {
  id?: string;
  namePrefix: string;
  value?: string[];
  onChange?: (next: string[]) => void;
  onReadStatus: (message: string) => void;
}) {
  const [video, setVideo] = useState("");
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [readError, setReadError] = useState("");
  const readRequest = useLatestRequest();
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
    const request = readRequest.start();
    const sliced = next.fileList.slice(0, 3);
    setFileList(sliced);
    setReadError("");
    const readingLabel = sliced.some(file => file.type?.startsWith("video/") || (file.url && isEvidenceVideo(file.url))) ? "凭证" : "图片";
    onReadStatus(sliced.length ? `${readingLabel}正在读取，请稍后提交` : "");
    void Promise.all(sliced.map(async (file) => (
      file.url ?? (file.originFileObj ? readEvidence(file.originFileObj) : null)
    ))).then((urls) => {
      if (!readRequest.isCurrent(request)) return;
      onReadStatus("");
      setFileList(sliced.map((file, i) => ({ ...file, url: urls[i] ?? undefined })));
      onChange?.(urls.filter((url): url is string => Boolean(url)));
    }).catch((error) => {
      if (!readRequest.isCurrent(request)) return;
      const message = error instanceof RangeError ? error.message
        : sliced.some(file => file.type?.startsWith("video/")) ? "视频读取失败，请移除或重新选择" : "图片读取失败，请移除或重新选择";
      onReadStatus(message);
      setReadError(message);
    });
  };
  return (
    <>
    <Upload
      id={id}
      listType="picture-card"
      accept={evidenceAccept}
      multiple
      itemRender={(node, file, _, actions) => file.url && isEvidenceVideo(file.url)
        ? <div><button type="button" onClick={() => setVideo(file.url!)}>播放视频</button>
            <button type="button" onClick={actions.remove}>移除视频</button></div> : node}
      maxCount={3}
      fileList={fileList}
      beforeUpload={(file) => {
        onReadStatus(file.type.startsWith("video/") ? "凭证正在读取，请稍后提交" : "图片正在读取，请稍后提交");
        return false;
      }}
      onChange={handleChange}
    >
      {fileList.length < 3 ? <div><span aria-hidden="true">＋</span>
        <div>图片或录屏</div></div> : null}
    </Upload>
    <Typography.Text type="secondary">最多 3 个文件，支持 MP4、MOV、WebM，单个视频不超过 14 MB</Typography.Text>
    {video && <AccountEvidenceVideo src={video} onClose={() => setVideo("")} />}
    {readError ? <div role="alert"><Typography.Text type="danger">{readError}</Typography.Text></div> : null}
    </>
  );
}

export function EvidenceImagesField({ name, title, required = false }: { name: string; title: string; required?: boolean }) {
  const status = useRef("");
  const compactLabel = name === "business_proof_images" || required;
  return (
    <CfgItem name={name} label={compactLabel ? title : title + "（选填）"}
      alwaysActive={required} alwaysRequired={required}
      className={compactLabel ? "account-secondary-images" : "account-secondary-images ui-wrap-form-labels"}
      rules={[
        { validator: async () => { if (status.current) throw new Error(status.current); } },
        ...(required ? [{ required: true, type: "array" as const, min: 1, message: `请上传${title}` }] : []),
      ]}>
      <EvidenceUpload namePrefix={title} onReadStatus={(message) => { status.current = message; }} />
    </CfgItem>
  );
}
