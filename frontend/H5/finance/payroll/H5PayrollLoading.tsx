import "./H5PayrollLoading.css";

/** 首次进入预留日期、操作和汇总区。切期时这些区域已挂载，只替换员工行。 */
export function H5PayrollLoading({ detailsOnly = false }: { detailsOnly?: boolean }) {
  return <div role="status" aria-label="正在加载工资" className="h5-payroll-loading">
    {!detailsOnly && <>
      <div aria-hidden="true" className="h5-payroll-loading__toolbar"><span /><span /><span /></div>
      <div aria-hidden="true" className="h5-payroll-loading__totals"><span /><span /><span /></div>
    </>}
    <div aria-hidden="true" className="h5-payroll-loading__list">
      {!detailsOnly && <span />}
      {[0, 1, 2].map(index => <div key={index}><span /><span /></div>)}
    </div>
  </div>;
}
