import { TopbarBrand } from "@/shared/ui/TopbarBrand";
import { LeftOutlined } from "@ant-design/icons";
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useH5Back } from "./useH5Back";
import "./H5Navigation.css";

// 只有正在显示的手机页面能将自己的标题和返回路径放入公共顶栏。
export const H5TopbarContext = createContext<HTMLDivElement | null>(null);

type PageHeaderProps = {
  title: string;
  parent: string;
  parentLabel: string;
  action?: ReactNode;
  inlineHeading?: boolean;
};

type HeadingProps = {
  title: string;
  titleId?: string;
  parentLabel: string;
  onBack: () => void;
};

function H5PageHeading({ title, titleId, parentLabel, onBack }: HeadingProps) {
  return <>
    <button type="button" className="h5-drilldown-page__back" aria-label={`返回${parentLabel}`} onClick={onBack}>
      <LeftOutlined aria-hidden />
    </button>
    <h2 id={titleId} className="ui-page-header__title">{title}</h2>
  </>;
}

/** 全屏抽屉盖住应用顶栏，返回按钮和标题需留在对话框的焦点范围内。 */
export function H5DrawerHeader(props: HeadingProps) {
  return <header className="topbar view-head">
    <div className="topbar__page"><H5PageHeading {...props} /></div>
    <div className="topbar__title" aria-hidden="true">
      <TopbarBrand />
    </div>
  </header>;
}

export function H5PageHeader({ title, parent, parentLabel, action, inlineHeading }: PageHeaderProps) {
  const topbar = useContext(H5TopbarContext);
  const back = useH5Back(parent);
  const heading = <H5PageHeading title={title} parentLabel={parentLabel} onBack={back} />;
  // 订单和库存详情将返回、标题与操作放在同一行，其他页面沿用顶栏导航。
  if (!topbar || inlineHeading) return <header className="h5-drilldown-page__header">{heading}{action}</header>;
  return <>
    {createPortal(heading, topbar)}
    {action && <div className="h5-drilldown-page__header h5-drilldown-page__actions">{action}</div>}
  </>;
}

export function H5DrilldownPage({ className = "ui-stack", children, ...header }: PageHeaderProps & {
  className?: string;
  children: ReactNode;
}) {
  return <section className={`h5-drilldown-page ${className}`} aria-label={header.title}>
    <H5PageHeader {...header} />
    {children}
  </section>;
}
