import { useState } from "react";
import { Alert, Space } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5SettingsIcon } from "@h5/settings/shared/H5SettingsIcon";
import type { Permission } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui";

export function ImportSteps({ file, ready, done }: { file: File | null; ready: boolean; done: boolean }) {
  const mobile = useH5Viewport();
  const step = !file ? 0 : ready || done ? 2 : 1;
  return <ol className="order-import-steps" aria-label="导入进度">
    {[mobile ? "选择文件" : "准备文件", mobile ? "预检文件" : "预检核对", done ? "导入完成" : mobile ? "确认导入" : "确认写入"].map((label, index) =>
      <li key={label} aria-current={index === step ? "step" : undefined} data-complete={index < step || done}>
        <span aria-hidden>{index < step || done ? "✓" : index + 1}</span>{label}
      </li>)}
  </ol>;
}

interface FileProps {
  subject: string;
  file: File | null;
  disabled: boolean;
  csv?: boolean;
  change: (file: File | null) => void;
}

export function ImportFile({ subject, disabled, file, change, csv }: FileProps) {
  const mobile = useH5Viewport();
  const [error, setError] = useState("");
  const formats = csv ? "CSV / XLSX" : "XLSX";
  function choose(files: FileList | null) {
    if (disabled || !files?.length) return;
    const next = files[0];
    const problem = files.length !== 1 ? "每次请选择一个文件" :
      !(csv ? /\.(csv|xlsx)$/i : /\.xlsx$/i).test(next.name) ? "请选择 " + formats + " 文件" :
      next.size > 10 * 1024 * 1024 ? "文件不能超过 10 MB" : "";
    setError(problem);
    change(problem ? null : next);
  }
  return <div className="import-drop" onDragOver={e => e.preventDefault()}
    onDrop={e => { e.preventDefault(); choose(e.dataTransfer.files); }}>
    <label className="order-import-file ui-file-picker">
      <span className="order-import-file__button" aria-hidden>
        {mobile && <H5SettingsIcon name="upload" size={16} />}选择文件
      </span>
      <input aria-label={`选择${subject}文件`} type="file" accept={csv ? ".csv,.xlsx" : ".xlsx"}
        disabled={disabled} onChange={event => { choose(event.target.files); event.target.value = ""; }} />
    </label>
    <small>{!mobile && "可拖入文件 · "}{formats} · 最大 10 MB</small>
    {!mobile && !file && !error && <span className="order-import-file__name">尚未选择</span>}
    {file && <div><span className="order-import-file__name">{file.name}</span> · {Math.ceil(file.size / 1024)} KB</div>}
    {error && <Alert type="error" message={error} />}
  </div>;
}

interface ActionProps {
  permission: Permission;
  previewing: boolean;
  executing: boolean;
  canCheck: boolean;
  ready: boolean;
  check: () => void;
  execute: () => void;
}

export function ImportActions({ permission, previewing, executing, canCheck, ready, check, execute }: ActionProps) {
  const mobile = useH5Viewport();
  return <Space wrap className="order-import-actions import-submit">
    <PermissionButton permission={permission} icon={mobile && <H5SettingsIcon name="inspect" size={16} />}
      onClick={check} loading={previewing} disabled={!canCheck || previewing || executing}>预检文件</PermissionButton>
    <PermissionButton permission={permission} type="primary" icon={mobile && <H5SettingsIcon name="check" size={16} />}
      onClick={execute} loading={executing} disabled={!ready || previewing || executing}>确认导入</PermissionButton>
  </Space>;
}
