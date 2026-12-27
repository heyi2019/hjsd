import { useH5Back } from "@h5/shared/ui/useH5Back";
import { useMemo, useState } from "react";
import { useH5CustomerNavigation } from "@h5/customers/shared/useH5CustomerNavigation";
import { counterpartiesApi } from "../../shared/api/counterparties.api";
import type { Counterparty } from "../../shared/api/types/customers";
import { appMessage } from "../../shared/ui/appFeedback";
import { useCounterpartyList } from "./useCounterpartyList";
import { usePartyDetailSelection } from "../shared/detail/usePartyDetailSelection";

export function useCounterpartyController(active: boolean, focusId?: number, counterpartyNo?: string, createdPeriod?: { from: string; to: string } | null) {
  const { mobile, openH5, h5Id, parent, returnToList } = useH5CustomerNavigation("counterparties");
  const auditSelection = useMemo(() => counterpartyNo ? { id: counterpartyNo } : null, [counterpartyNo]);
  const sourceParent = parent === "/customers" && auditSelection ? "/customers?tab=counterparties" : parent;
  const closeAudit = useH5Back(sourceParent);
  const h5Selection = useMemo(() => h5Id ? { id: h5Id } : mobile ? auditSelection : null, [h5Id, mobile, auditSelection]);
  // 合作方类型是动态 ID 字典，加载期保持 null 以禁用新建按钮，不臆造静态选项。
  const { statusFilter, setStatusFilter, searchInput, setSearchInput, keyword, setKeyword, creatorFilter, setCreatorFilter,
    rows, total, counts, countsError, loading, error, sortDesc, setSortDesc, page, setPage, pageSize, setPageSize, load } = useCounterpartyList(active, createdPeriod);
  const [open, setOpen] = useState(false);
  const [mergeSource, setMergeSource] = useState<Counterparty | null>(null);
  const [editTarget, setEditTarget] = useState<Counterparty | null>(null);
  const { detailSelection, openDetail, closeDetail } = usePartyDetailSelection<Counterparty>(active, focusId, rows);

  const changeStatus = async (row: Counterparty) => {
    if (!row.revision) throw new Error("合作方版本缺失，请刷新后重试");
    await counterpartiesApi.setStatus(row.id, row.status !== "ACTIVE", row.revision);
    appMessage.success(row.status === "ACTIVE" ? "合作方已拉黑，历史关系保留" : "合作方已解除拉黑");
    await load();
    returnToList();
  };
  return {
    mobile, openH5, parent, returnToList, auditSelection, sourceParent, closeAudit, h5Selection,
    statusFilter, setStatusFilter, searchInput, setSearchInput, keyword, setKeyword, creatorFilter,
    setCreatorFilter, rows, total, counts, countsError, loading, error, sortDesc, setSortDesc, page,
    setPage, pageSize, setPageSize, load, open, setOpen, mergeSource, setMergeSource, editTarget,
    setEditTarget, detailSelection, openDetail, closeDetail, changeStatus
  };
}
