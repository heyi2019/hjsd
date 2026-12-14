import axios from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../shared/api/client";
import { downloadBlob } from "../../shared/api/download";
import { orderImportApi, type EditKey, type ExistingOrderAction, type ImportEdits, type ImportHistory, type ImportPreview, type ImportResult, type ImportSection } from "../../shared/api/orderImport.api";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useMountedRef } from "../../shared/hooks/useMountedRef";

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

export function useOrderImport(loadHistory = true) {
  const [mapping, setMapping] = useState<OrderImportPreset["mapping"]>(emptyMapping);
  const rules = Object.keys(mapping.aliases).length || Object.keys(mapping.defaults).length
    ? JSON.stringify(mapping) : undefined;
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<"ledger" | "details">("ledger");
  const [sections, setSections] = useState<ImportSection[]>([]);
  const [existing, setExisting] = useState<ExistingOrderAction>("skip");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [history, setHistory] = useState<ImportHistory[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [historyUnavailable, setHistoryUnavailable] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [revertingId, setRevertingId] = useState<number | null>(null);
  const edits = useRef<ImportEdits>({});
  const busy = useRef(false);
  const checking = useRef(false);
  const downloadRequest = useLatestRequest();
  const downloadingRef = useRef(false);
  const request = useLatestRequest();
  const historyRequest = useLatestRequest();
  const mounted = useMountedRef();
  const selected = mode === "details" ? sections : [];

  const refreshHistory = useCallback(async () => {
    if (!mounted.current) return;
    const token = historyRequest.start();
    setHistoryLoading(true);
    try {
      const data = await orderImportApi.history();
      if (historyRequest.isCurrent(token)) {
        if (!Array.isArray(data)) throw new Error("导入记录数据不完整，请重新加载");
        setHistory(data);
        setHistoryError("");
        setHistoryUnavailable(false);
      }
    } catch (cause) {
      if (historyRequest.isCurrent(token)) {
        setHistory([]);
        setHistoryUnavailable(true);
        setHistoryError(importError(cause).message);
      }
    } finally {
      if (historyRequest.isCurrent(token)) setHistoryLoading(false);
    }
  }, [historyRequest, mounted]);
  useEffect(() => { if (loadHistory) void refreshHistory(); }, [refreshHistory, loadHistory]);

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
    checking.current = false;
    setPreview(null);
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

  async function check() {
    if (!file || busy.current || checking.current) return;
    checking.current = true;
    const token = request.start();
    setPreview(null);
    setResult(null);
    setError("");
    setPreviewing(true);
    try {
      const data = await orderImportApi.preview(file, existing, selected, edits.current, rules);
      if (request.isCurrent(token)) setPreview(data);
    } catch (cause) {
      if (request.isCurrent(token)) setError(importError(cause).message);
    } finally {
      if (request.isCurrent(token)) {
        checking.current = false;
        setPreviewing(false);
      }
    }
  }

  function applyEdit(index: EditKey, patch: Record<string, string>) {
    if (busy.current || checking.current || !preview) return;
    edits.current[index] = { ...edits.current[index], ...patch };
    void check();
  }

  async function execute() {
    if (!file || !preview || busy.current || checking.current || preview.detail_errors.length || preview.rows.some((row) => row.action === "error" || row.errors.length)) return;
    busy.current = true;
    setExecuting(true);
    setError("");
    try {
      const data = await orderImportApi.execute(file, existing, selected, preview.numbering_token, edits.current, rules);
      if (!mounted.current) return;
      setResult(data);
      setPreview(null);
      await refreshHistory();
    } catch (cause) {
      if (!mounted.current) return;
      const failure = importError(cause);
      setError(failure.message);
      if (preview.numbering_token && axios.isAxiosError(cause) && cause.response?.status === 422) {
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
    invalidate();
    invalidateTemplate();
    edits.current = {};
    setMapping(value?.mapping ?? emptyMapping);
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
    mapping, applyPreset, file, mode, sections, existing, preview, result, error, previewing, executing, downloading,
    history, historyError, historyUnavailable, historyLoading, refreshHistory, revertingId, blocked,
    changeMode, changeSections, changeExisting, changeFile, download, check, applyEdit, execute, revert,
  };
}
