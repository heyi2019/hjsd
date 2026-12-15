import { CopyOutlined } from "@ant-design/icons";
import { Tooltip } from "antd";
import { copyText } from "../lib/clipboard";
import { appMessage } from "./appFeedback";
import "./CopyableValue.css";

export function CopyableValue({ label, value, inline = false }: { label: string; value: string; inline?: boolean }) {
  const canCopy = value !== "-" && value.trim().length > 0;

  const copy = async () => {
    if (!canCopy) return;
    try {
      await copyText(value);
      appMessage.success(`${label}已复制`);
    } catch {
      appMessage.error(`复制${label}失败，请长按内容手动复制`);
    }
  };

  return (
    <span className={inline ? "ui-copyable-value ui-copyable-value--inline" : "ui-copyable-value"}>
      <span>{value}</span>
      {canCopy ? (
        <Tooltip title={`复制${label}`}>
          <button
            type="button"
            className="ui-copyable-value__button"
            aria-label={`复制${label}`}
            onClick={() => void copy()}
          >
            <CopyOutlined />
          </button>
        </Tooltip>
      ) : null}
    </span>
  );
}
