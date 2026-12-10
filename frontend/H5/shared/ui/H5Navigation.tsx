import { LeftOutlined, RightOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import "./H5Navigation.css";

export function H5NavLink({ to, children }: { to: string; children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <Link className="h5-page-menu__link" to={to} state={{ h5Parent: pathname }}>
      {children}<RightOutlined aria-hidden />
    </Link>
  );
}

type ParentPage = {
  parent: string;
  parentLabel: string;
};

export function H5BackButton({ parent, parentLabel }: ParentPage) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const back = () => {
    // 从父页点进来时回退历史；直接打开子页时，仍返回应用内的上一级。
    if (state?.h5Parent === parent) navigate(-1);
    else navigate(parent, { replace: true });
  };
  return <button type="button" className="h5-drilldown-page__back" aria-label={`返回${parentLabel}`} onClick={back}>
    <LeftOutlined aria-hidden />
  </button>;
}

export function H5PageHeader({ title, parent, parentLabel, action }: ParentPage & {
  title: string;
  action?: ReactNode;
}) {
  return (
    <header className="h5-drilldown-page__header">
      <H5BackButton parent={parent} parentLabel={parentLabel} />
      <h2 className="ui-page-header__title">{title}</h2>
      {action}
    </header>
  );
}
