import { Button } from "antd";

const labels = {
  客户: "客户档案",
  合作方: "合作方",
  需求: "客户需求",
};

type Props = {
  subject: keyof typeof labels;
  unavailable: boolean;
  filtered: boolean;
  onClear?: () => void;
};

/** 客户中心两端共用。只有能清除全部生效条件时才提供重置操作。 */
export function CustomerListEmpty({ subject, unavailable, filtered, onClear }: Props) {
  const label = labels[subject];
  if (unavailable) return <span>{subject === "客户" ? subject : label}数据不可用，请点击重新加载</span>;
  if (!filtered) return <span>暂无{label}</span>;
  return <div>
    <div role="status">没有符合条件的{label}，请调整筛选条件</div>
    {onClear && <Button type="link" onClick={onClear}>清空{subject}筛选条件</Button>}
  </div>;
}
