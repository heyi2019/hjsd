import { Space } from "antd";
import type { ReactNode } from "react";

type Props = {
  mobile: boolean;
  provider: string;
  model: ReactNode;
  status: ReactNode;
  edit: ReactNode;
  test: ReactNode;
  help: ReactNode;
  toggle?: ReactNode;
};

/** 手机的问号独立于行内按钮组，避免参与操作计数和分行。 */
export function AiModelRow({ mobile, provider, model, status, edit, test, help, toggle }: Props) {
  return <div className="ai-model-row">
    <strong>{provider}</strong>
    <span>{model}</span>
    <span>{status}</span>
    <Space wrap className={mobile ? "h5-inline-actions" : undefined}>
      {edit}
      {mobile ? test : <span>{test}{help}</span>}
      {toggle}
    </Space>
    {mobile && <span className="ai-model-row__help">{help}</span>}
  </div>;
}
