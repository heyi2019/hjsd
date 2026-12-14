/** 标题旁的说明入口，支持悬停、点击和键盘聚焦。 */
import { QuestionCircleOutlined } from "@ant-design/icons";
import { Button, Tooltip } from "antd";
import type { ReactNode } from "react";

export function HelpHint({ label, children }: { label: string; children: ReactNode }) {
  return <Tooltip trigger={["hover", "focus", "click"]} title={children}>
    <Button type="text" size="small" aria-label={`${label}说明`} icon={<QuestionCircleOutlined />}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()} />
  </Tooltip>;
}
