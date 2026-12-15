import { TopbarBrand } from "@/shared/ui/TopbarBrand";
import { LeftOutlined, RightOutlined } from "@ant-design/icons";
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router-dom";
import { useH5Back } from "./useH5Back";
import "./H5Navigation.css";

// 只有正在显示的手机页面能将自己的标题和返回路径放入公共顶栏。
export const H5TopbarContext = createContext<HTMLDivElement | null>(null);

export function H5NavLink({ to, children }: { to: string; children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <Link className="h5-page-menu__link" to={to} state={{ h5Parent: pathname }}>
      {children}<RightOutlined aria-hidden />
    </Link>
  );
}

type PageHeaderProps = {
  title: string;
  parent: string;
  parentLabel: string;
  action?: ReactNode;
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

export function H5PageHeader({ title, parent, parentLabel, action }: PageHeaderProps) {
  const topbar = useContext(H5TopbarContext);
  const back = useH5Back(parent);
  const heading = <H5PageHeading title={title} parentLabel={parentLabel} onBack={back} />;
  // 桌面直链与独立页面仍保留页内导航。详情操作始终跟随正文和权限状态。
  if (!topbar) return <header className="h5-drilldown-page__header">{heading}{action}</header>;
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
