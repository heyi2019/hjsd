import { H5Pagination, paginationTotal } from "@h5/shared/ui/H5Pagination";
import type { TrainingFeature } from "@/shared/api/aiTraining.api";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useListViewColumns } from "@/shared/lib/listColumns";
import { Pagination } from "antd";
import { useState } from "react";
import "./AiTrainingPanel.css";

const scopes: Record<TrainingFeature, string> = {
  finder: "AI_FINDER_TRAINING", artwork: "AI_ARTWORK_TRAINING",
  description: "AI_DESCRIPTION_TRAINING", acquisition: "AI_ACQUISITION_TRAINING",
};

export function useTrainingPage(feature: TrainingFeature, label: string, disabled: boolean, count?: number, mobilePageSize = 10) {
  const mobile = useH5Viewport();
  const { view } = useListViewColumns(scopes[feature], !mobile);
  const [size, setSize] = useState<number>();
  const [page, setPage] = useState(1);
  const Pager = mobile ? H5Pagination : Pagination;
  const pageSize = mobile ? mobilePageSize : size ?? view?.page_size ?? 10;
  const current = count === undefined ? page : Math.min(page, Math.max(1, Math.ceil(count / pageSize)));
  const renderPager = (total: number) => total > (mobile ? pageSize : 0) && (
    <Pager className={mobile ? undefined : "training-pagination"} aria-label={label + "分页"}
      current={current} total={total} pageSize={pageSize} disabled={disabled}
      showTotal={paginationTotal}
      showSizeChanger={!mobile} pageSizeOptions={[10, 20, 50, 100]}
      onChange={(next, nextSize) => {
        if (nextSize !== pageSize) { setSize(nextSize); setPage(1); }
        else setPage(next);
      }} />
  );
  return { offset: (current - 1) * pageSize, pageSize, setPage, renderPager };
}

/** 只分页显示。选中项、统计、导出及评测仍按完整数据集计算。 */
export function useTrainingPagination<T>(items: T[], label: string, disabled: boolean, feature: TrainingFeature = "finder", mobilePageSize?: number) {
  const { offset, pageSize, setPage, renderPager } = useTrainingPage(feature, label, disabled, items.length, mobilePageSize);
  return { rows: items.slice(offset, offset + pageSize), setPage, pager: renderPager(items.length) };
}
