import type { ReactNode } from "react";
import "../H5DetailGroup.css";
import "../H5TableRecord.css";

export type H5DetailField = {
  key: string;
  label: ReactNode;
  value: ReactNode;
  wide?: boolean;
};

/** 已按业务配置筛选的详情字段，沿用记录摘要的双列布局。 */
export function H5DetailFields({ fields }: { fields: readonly H5DetailField[] }) {
  if (!fields.length) return null;
  return <dl className="h5-record__fields h5-detail-fields h5-detail-fields--inline">
    {fields.map(({ key, label, value, wide }) => (
      <div key={key} data-field-key={key} className={wide ? "h5-detail-field--wide" : undefined}>
        <dt>{label}</dt>
        <dd>{value === "" || value == null ? "—" : value}</dd>
      </div>
    ))}
  </dl>;
}
