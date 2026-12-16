import { Space } from "antd";
import type { ReactNode } from "react";

type Props = {
  criteria: ReactNode;
  shortcuts?: ReactNode;
  categories?: ReactNode;
  tools?: ReactNode;
  className?: string;
  id?: string;
};

/** 桌面列表统一入口。查询条件优先，分类台账另起一行，排序和导出始终成组。 */
export function DesktopToolbar({ criteria, shortcuts, categories, tools, className = "", id }: Props) {
  const actions = tools && <div className="ui-toolbar-tools">{tools}</div>;
  return (
    <div id={id} className={`ui-filter-bar ui-filter-bar--spaced ui-desktop-toolbar ${className}`}>
      {categories ? <>
        <div className="ledger-criteria">{criteria}</div>
        {shortcuts}
        <div className="ledger-categories">{categories}{actions}</div>
      </> : <>{criteria}{shortcuts}{actions}</>}
    </div>
  );
}

/** PC 操作整组换行，手机沿用各页面的 Space 网格。 */
export function GroupedToolbar({ mobile, mobileClassName, criteria, tools, className }: Pick<Props, "criteria" | "tools" | "className"> & {
  mobile: boolean;
  mobileClassName: string;
}) {
  return mobile
    ? <Space wrap className={mobileClassName}>{criteria}{tools}</Space>
    : <DesktopToolbar className={className} criteria={criteria} tools={tools} />;
}
