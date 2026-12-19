import axios from "axios";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { poolsApi } from "@/shared/api/pools.api";
import { useReferenceList } from "@/shared/hooks/useReferenceList";
import { activePoolList } from "@/shared/lib/referenceOptions";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../../shared/api/client";
import { downloadBlob } from "../../shared/api/download";
import { orderImportApi, type EditKey, type ExistingOrderAction, type ImportEdits, type ImportPreview, type ImportResult, type ImportSection } from "../../shared/api/orderImport.api";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import { useOrderImportHistory } from "./useOrderImportHistory";

function importError(error: unknown): { message: string; preview?: ImportPreview } {
  const detail = axios.isAxiosError(error) ? error.response?.data?.details : undefined;
  const location = detail && typeof detail === "object"
    ? [detail.sheet, detail.row ? `第 ${detail.row} 行` : null, detail.field, Array.isArray(detail.columns) ? detail.columns.join("、") : null].filter(Boolean).join(" · ")
    : "";
  return { message: [location, errorMessage(error)].filter(Boolean).join("："), preview: detail?.preview };
}


export interface OrderImportPreset {
  mode: "ledger" | "details";
  sections: ImportSection[];
  existing: ExistingOrderAction;
  mapping: { aliases: Record<string, string>; defaults: Record<string, string> };
}

const emptyMapping = { aliases: {}, defaults: {} };

export function useOrderImport(loadHistory = true, mobile = false, defaultHistorySize = 10) {
  const [mapping, setMapping] = useState<OrderImportPreset["mapping"]>(emptyMapping);
  const rules = Object.keys(mapping.aliases).length || Object.keys(mapping.defaults).length
    ? JSON.stringify(mapping) : undefined;
  const pools = useReferenceList("pools", poolsApi.list, loadHistory);
  const [poolId, setPoolId] = useState<number>();
  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current || !pools.settled || pools.error || pools.loading) return;
    initialized.current = true;
    const active = activePoolList(pools.items);
    setPoolId(active.find(pool => pool.is_default)?.id ?? (active.length === 1 ? active[0].id : undefined));
  }, [pools.items, pools.settled, pools.error, pools.loading]);
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<"ledger" | "details">("ledger");
  const [sections, setSections] = useState<ImportSection[]>([]);
  const [existing, setExisting] = useState<ExistingOrderAction>("skip");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  // 编辑重检时保留已打开的行，但旧预览及编号不能再用于确认导入。
  const [previousPreview, setPreviousPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const { setHistoryError, refreshHistory, ...historyState } = useOrderImportHistory(loadHistory, defaultHistorySize);
  const [revertingId, setRevertingId] = useState<number | null>(null);
  const edits = useRef<ImportEdits>({});
  const workbookRef = useRef<string>();
  const importDraft = useIdempotencyDraft();
  const busy = useRef(false);
  const checking = useRef(false);
  const downloadRequest = useLatestRequest();
  const downloadingRef = useRef(false);
  const request = useLatestRequest();
  const mounted = useMountedRef();
  const selected = mode === "details" ? sections : [];

  async function revert(id: number) {
    if (busy.current) return;
    busy.current = true;
    setRevertingId(id);
    setHistoryError("");
    try {
      await orderImportApi.revert(id);
      invalidate();
      await refreshHistory();
    } catch (cause) {
      setHistoryError(importError(cause).message);
    } finally {
      setRevertingId(null);
      busy.current = false;
    }
  }

  function invalidate() {
    request.invalidate();
    workbookRef.current = undefined;
    checking.current = false;
    setPreview(null);
    setPreviousPreview(null);
    setResult(null);
    setError("");
    setPreviewing(false);
  }

  function invalidateTemplate() {
    downloadRequest.invalidate();
    downloadingRef.current = false;
    setDownloading(false);
  }

  async function download() {
    if (!mounted.current || downloadingRef.current) return;
    const token = downloadRequest.start();
    downloadingRef.current = true;
    setDownloading(true);
    try {
      const file = await orderImportApi.template(selected, rules);
      if (downloadRequest.isCurrent(token)) downloadBlob(file, "订单导入模板.xlsx");
    } catch (cause) {
      if (downloadRequest.isCurrent(token)) setError(importError(cause).message);
    } finally {
      if (downloadRequest.isCurrent(token)) {
        downloadingRef.current = false;
        setDownloading(false);
      }
    }
  }

  async function runPreview(draft?: ImportEdits) {
    if (!file || busy.current || checking.current) return;
    checking.current = true;
    const token = request.start();
    setPreviousPreview(draft ? preview ?? previousPreview : null);
    setPreview(null);
    setResult(null);
    setError("");
    setPreviewing(true);
    try {
      const input = workbookRef.current ?? file;
      const activeEdits = draft ?? edits.current;
      const data = await orderImportApi.preview(input, existing, selected, activeEdits, rules, poolId).catch(error => {
        if (typeof input !== "string" || !request.isCurrent(token) || !axios.isAxiosError(error)
          || error.response?.status !== 404 || error.response.data?.details?.workbook_expired !== true) throw error;
        workbookRef.current = undefined;
        return orderImportApi.preview(file, existing, selected, activeEdits, rules, poolId);
      });
      if (!request.isCurrent(token)) return;
      workbookRef.current = data.workbook_ref;
      if (draft) edits.current = draft;
      setPreviousPreview(null);
      importDraft.reset();
      setPreview(data);
    } catch (cause) {
      if (!request.isCurrent(token)) return;
      const message = importError(cause).message;
      if (draft) return message;
      setError(message);
    } finally {
      if (request.isCurrent(token)) {
        checking.current = false;
        setPreviewing(false);
      }
    }
  }

  async function check() {
    await runPreview();
  }

  async function applyEdit(index: EditKey, patch: Record<string, string>) {
    if (busy.current || checking.current || (!preview && !previousPreview)) return;
    const next = { ...edits.current, [index]: { ...edits.current[index], ...patch } };
    if (!mobile) return runPreview(next);
    edits.current = next;
    await check();
  }

  async function execute() {
    if (!file || !preview || busy.current || checking.current || preview.detail_errors.length || preview.rows.some((row) => row.action === "error" || row.errors.length)) return;
    busy.current = true;
    setExecuting(true);
    setError("");
    try {
      const data = await orderImportApi.execute(file, existing, selected, preview.numbering_token, edits.current, rules, poolId, preview.revision, importDraft.get().key);
      if (!mounted.current) return;
      setResult(data);
      setPreview(null);
      await refreshHistory(true);
    } catch (cause) {
      if (!mounted.current) return;
      const failure = importError(cause);
      setError(failure.message);
      if (axios.isAxiosError(cause) && (cause.response?.status === 409 || (preview.numbering_token && cause.response?.status === 422))) {
        setPreview(null);
      } else if (failure.preview) {
        setPreview(failure.preview);
      }
    } finally {
      busy.current = false;
      if (mounted.current) setExecuting(false);
    }
  }

  const blocked = !preview || preview.detail_errors.length > 0 || preview.rows.some((row) => row.action === "error" || row.errors.length > 0);
  function changeMode(value: "ledger" | "details") {
    invalidate();
    invalidateTemplate();
    setMode(value);
  }

  function changeSections(value: ImportSection[]) {
    invalidate();
    invalidateTemplate();
    setSections(value);
  }

  function changeExisting(value: ExistingOrderAction) {
    invalidate();
    setExisting(value);
    if (value === "inventory") {
      setMapping(emptyMapping);
      edits.current = {};
      invalidateTemplate();
      setMode("ledger");
      setSections([]);
    }
  }

  function applyPreset(value: OrderImportPreset | null) {
    if (busy.current) return;
    const nextMapping = { aliases: { ...value?.mapping.aliases }, defaults: { ...value?.mapping.defaults } };
    for (const group of ["aliases", "defaults"] as const) {
      const legacy = nextMapping[group]["游戏/产品类型"];
      if (legacy === undefined) continue;
      if (nextMapping[group]["游戏类型"] !== undefined && nextMapping[group]["游戏类型"] !== legacy) {
        setError("导入模板的游戏类型字段重复，请核对后重新保存");
        return;
      }
      nextMapping[group]["游戏类型"] = legacy;
      delete nextMapping[group]["游戏/产品类型"];
    }
    invalidate();
    invalidateTemplate();
    edits.current = {};
    setMapping(nextMapping);
    setMode(value?.mode ?? "ledger");
    setSections(value?.sections ?? []);
    setExisting(value?.existing ?? "skip");
  }

  function changeFile(value: File | null) {
    invalidate();
    edits.current = {};
    setFile(value);
  }

  return {
    pools, poolId, changePool(value?: number) {
      initialized.current = true;
      invalidate();
      setPoolId(value);
    },
    mapping, applyPreset, file, mode, sections, existing, preview, previousPreview, result, error, previewing, executing, downloading,
    ...historyState, refreshHistory, revertingId, blocked,
    changeMode, changeSections, changeExisting, changeFile, download, check, applyEdit, execute, revert,
  };
}
