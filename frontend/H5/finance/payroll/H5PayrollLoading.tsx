import { H5ListSkeleton } from "../../shared/ui/H5ListSkeleton";

/** 页签模块和首次工资查询共用占位，避免中途切换成空明细。 */
export function H5PayrollLoading() {
  return <div role="status" aria-label="正在加载工资"><H5ListSkeleton rows={3} /></div>;
}
