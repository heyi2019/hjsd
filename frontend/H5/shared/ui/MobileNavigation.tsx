import { LeftOutlined, RightOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import "./MobileNavigation.css";

export function MobileNavLink({ to, children }: { to: string; children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <Link className="mobile-page-menu__link" to={to} state={{ mobileParent: pathname }}>
      {children}<RightOutlined aria-hidden />
    </Link>
  );
}

type ParentPage = {
  parent: string;
  parentLabel: string;
};

export function MobileBackButton({ parent, parentLabel }: ParentPage) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const back = () => {
    // 从父页点进来时回退历史；直接打开子页时，仍返回应用内的上一级。
    if (state?.mobileParent === parent) navigate(-1);
    else navigate(parent, { replace: true });
  };
  return <button type="button" className="mobile-drilldown-page__back" aria-label={`返回${parentLabel}`} onClick={back}>
    <LeftOutlined aria-hidden />
  </button>;
}

export function MobilePageHeader({ title, parent, parentLabel, action }: ParentPage & {
  title: string;
  action?: ReactNode;
}) {
  return (
    <header className="mobile-drilldown-page__header">
      <MobileBackButton parent={parent} parentLabel={parentLabel} />
      <h2 className="ui-page-header__title">{title}</h2>
      {action}
    </header>
  );
}
