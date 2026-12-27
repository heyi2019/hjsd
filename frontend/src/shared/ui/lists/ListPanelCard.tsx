import type { ReactNode } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { HelpHint } from "../HelpHint";
import { ListCard } from "./ListCard";
import { ListFilterFocusScope } from "../filters/ListFilterFocus";
import { ListFilterBar, type ListFilterOptions } from "../toolbar/ListFilterBar";
import { useListFilterExpansion } from "../toolbar/useListFilterExpansion";
import "./ListPanelCard.css";

export function ListPanelCard({ title, titleExtra, help, headingLevel = 2, showH5Title = false, hideTitle = false, className = "", notices, createAction, h5CreateInToolbar, h5ToolbarAboveTitle, stats, desktopLayout, children, ...toolbar }: ListFilterOptions & {
  title: string;
  titleExtra?: ReactNode;
  help?: ReactNode;
  headingLevel?: 2 | 3;
  createAction?: ReactNode;
  /** 手机列表将新建放在筛选右侧，桌面仍保留在卡片标题栏。 */
  h5CreateInToolbar?: boolean;
  h5ToolbarAboveTitle?: boolean;
  showH5Title?: boolean;
  hideTitle?: boolean;
  className?: string;
  notices?: ReactNode;
  stats?: ReactNode;
  desktopLayout?: "summary" | "report";
  children: ReactNode;
}) {
  const mobile = useH5Viewport();
  const { expanded, onToggle } = useListFilterExpansion();
  const inlineCreate = mobile && h5CreateInToolbar && Boolean(toolbar.filters);
  const headerAction = inlineCreate ? undefined : createAction;
  const showHeader = !mobile || showH5Title || Boolean(headerAction) || Boolean(help);
  const heading = help ? <HelpHint label={title} text={hideTitle ? undefined : title}>{help}</HelpHint> : hideTitle ? undefined : title;
  const detached = !mobile && desktopLayout;
  const toolbarAboveTitle = mobile && h5ToolbarAboveTitle;
  const bar = <ListFilterBar {...toolbar} mobile={mobile} expanded={expanded} onToggle={onToggle}
    mobileAction={inlineCreate ? createAction : undefined} />;
  return <ListFilterFocusScope>
    {detached === "report" && <div className="desktop-report-bar">{bar}</div>}
    {toolbarAboveTitle && <div className="ui-h5-list-toolbar">{bar}</div>}
    {detached && stats}
    <ListCard className={className} h5List={mobile} headingLevel={hideTitle ? undefined : headingLevel} headingLabel={title}
      title={showHeader ? heading : undefined}
      titleExtra={showHeader ? titleExtra : undefined} extra={headerAction}>
      {notices}
      {detached !== "report" && !toolbarAboveTitle && bar}
      {!detached && stats}
      {children}
    </ListCard>
  </ListFilterFocusScope>;
}
