import { Tag } from "antd";
import type { ReactNode } from "react";

export function ListFilterTag({ clearLabel, onClear, children }: {
  clearLabel: string;
  onClear: () => void;
  children: ReactNode;
}) {
  return <Tag closable closeIcon={<span aria-label={clearLabel}>×</span>} onClose={onClear}>{children}</Tag>;
}
