import { InboxOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";
import "./H5EmptyState.css";

export function H5EmptyState({ children }: { children: ReactNode }) {
  return <div className="h5-empty-state">
    <InboxOutlined aria-hidden />
    <div>{children}</div>
  </div>;
}
