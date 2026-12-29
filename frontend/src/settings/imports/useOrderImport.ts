import axios from "axios";
import { useImportSession } from "./useImportSession";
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
  const request = useImportSession();
  const previewing = request.pending === "preview";
  const executing = request.pending === "execute";
  const [downloading, setDownloading] = useState(false);
  const { setHistoryError, refreshHistory, ...historyState } = useOrderImportHistory(loadHistory, defaultHistorySize);
  const [revertingId, setRevertingId] = useState<number | null>(null);
  const edits = useRef<ImportEdits>({});
  const workbookRef = useRef<string>();
  const reverting = useRef(false);
  const downloadRequest = useLatestRequest();
  const downloadingRef = useRef(false);
  const mounted = useMountedRef();
  const selected = mode === "details" ? sections : [];

  async function revert(id: number) {
    if (reverting.current || request.writing()) return;
    reverting.current = true;
    setRevertingId(id);
    setHistoryError("");
    try {
      await orderImportApi.revert(id);
      if (!mounted.current) return;
      invalidate();
      await refreshHistory();
    } catch (cause) {
      if (mounted.current) setHistoryError(importError(cause).message);
    } finally {
      if (mounted.current) setRevertingId(null);
      reverting.current = false;
    }
  }

  function invalidate() {
    request.invalidate();
    workbookRef.current = undefined;
    setPreview(null);
    setPreviousPreview(null);
    setResult(null);
    setError("");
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
    if (!file || reverting.current) return;
    const token = request.start("preview");
    if (token === null) return;
    setPreviousPreview(draft ? preview ?? previousPreview : null);
    setPreview(null);
    setResult(null);
    setError("");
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
      setPreview(data);
    } catch (cause) {
      if (!request.isCurrent(token)) return;
      const message = importError(cause).message;
      if (draft) return message;
      setError(message);
    } finally {
      request.finish(token);
    }
  }

  async function check() {
    await runPreview();
  }

  async function applyEdit(index: EditKey, patch: Record<string, string>) {
    if (reverting.current || request.busy() || (!preview && !previousPreview)) return;
    const next = { ...edits.current, [index]: { ...edits.current[index], ...patch } };
    if (!mobile) return runPreview(next);
    edits.current = next;
    await check();
  }

  async function execute() {
    if (!file || !preview || reverting.current || request.busy() || preview.detail_errors.length || preview.rows.some((row) => row.action === "error" || row.errors.length)) return;
    const token = request.start("execute");
    if (token === null) return;
    setError("");
    try {
      const key = request.key(JSON.stringify([preview.numbering_token, preview.revision, edits.current]));
      const data = await orderImportApi.execute(file, existing, selected, preview.numbering_token,
        edits.current, rules, poolId, preview.revision, key);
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
      request.finish(token);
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
    if (reverting.current || executing) return;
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
