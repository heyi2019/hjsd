import { CopyOutlined, EyeInvisibleOutlined, EyeOutlined } from "@ant-design/icons";
import { useState } from "react";
import { Tooltip } from "antd";
import { copyText } from "../lib/clipboard";
import { appMessage } from "./appFeedback";
import "./CopyableValue.css";

export function CopyableValue({ label, value, inline = false, maskable = false, buttonOnly = false, nativeTitle = false }: {
  label: string; value: string; inline?: boolean; maskable?: boolean; buttonOnly?: boolean; nativeTitle?: boolean;
}) {
  const canCopy = value !== "-" && value.trim().length > 0;
  const [revealed, setRevealed] = useState(false);
  const protectedValue = maskable && canCopy;

  const copy = async () => {
    if (!canCopy) return;
    try {
      await copyText(value);
      appMessage.success(`${label}已复制`);
    } catch {
      appMessage.error(`复制${label}失败，请长按内容手动复制`);
    }
  };

  const copyLabel = `复制${label}`;
  const copyButton = (
    <button type="button" className="ui-copyable-value__button" aria-label={copyLabel}
      title={nativeTitle ? copyLabel : undefined} onClick={() => void copy()}>
      <CopyOutlined />
    </button>
  );
  return (
    <span data-identifier={/编号|单号|流水号|合约号/.test(label) || undefined} className={inline ? "ui-copyable-value ui-copyable-value--inline" : "ui-copyable-value"}>
      {!buttonOnly && <span className={protectedValue && !revealed ? "ui-copyable-value__mask" : undefined}>{protectedValue && !revealed ? "••••••" : value}</span>}
      {protectedValue && (
        <button type="button" className="ui-copyable-value__button ui-copyable-value__visibility" aria-label={`${revealed ? "隐藏" : "显示"}${label}`}
          onClick={() => setRevealed(!revealed)}>
          {revealed ? <EyeOutlined /> : <EyeInvisibleOutlined />}
        </button>
      )}
      {canCopy && (nativeTitle ? copyButton : <Tooltip title={copyLabel}>{copyButton}</Tooltip>)}
    </span>
  );
}
