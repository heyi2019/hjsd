import { useEffect, useState } from "react";
import type { UploadPurpose } from "@/shared/api/artwork.api";
import { normalizeError } from "@/shared/api/client";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { stitchScreenshots } from "./stitchScreenshots";

export type ArtworkPick = { file: File; key: string; purpose: UploadPurpose; id?: number; error?: string; saved?: boolean };
type Frame = { items: ArtworkPick[]; autoPreview: boolean };
const MAX_UNDO = 20;

export function useScreenshotEditor(enabled: boolean, locked: () => boolean, onEdit: () => void) {
  const [frames, setFrames] = useState<Frame[]>([{ items: [], autoPreview: false }]);
  const [uploads, setUploads] = useState(new Map<string, Pick<ArtworkPick, "id" | "error">>());
  const [index, setIndex] = useState(0);
  const frame = frames[index];
  const { items, autoPreview } = frame;
  const preview = autoPreview && items.length > 1;
  // 历史只保留文件引用与顺序，长图只缓存最近一次的结果。
  const [cache, setCache] = useState<{ items: ArtworkPick[]; blob: Blob }>();
  const [error, setError] = useState("");
  const session = useRequestSession(frame);
  const result = preview && cache?.items === items ? cache.blob : undefined;

  useEffect(() => {
    if (!preview || result) return;
    const token = session.start();
    const current = () => session.isCurrent(token);
    const timer = window.setTimeout(async () => {
      try {
        const blob = await stitchScreenshots(items.map(item => item.file), current);
        if (blob && current()) setCache({ items, blob });
      } catch (reason) {
        if (current()) setError(normalizeError(reason).message);
      }
    }, 160);
    return () => {
      window.clearTimeout(timer);
      session.invalidate();
    };
  }, [frame, items, preview, result, session]);

  function edit(next: ArtworkPick[], show = autoPreview && next.length > 0) {
    if (locked()) return;
    if (next !== items) onEdit();
    setError("");
    const past = enabled ? frames.slice(Math.max(0, index + 1 - MAX_UNDO), index + 1) : [];
    setFrames([...past, { items: next, autoPreview: enabled && show }]);
    setIndex(past.length);
    if (!items.length) setCache(undefined);
  }

  function seek(to: number) {
    if (locked() || !frames[to]) return;
    if (frames[to].items !== items) onEdit();
    setError("");
    setIndex(to);
  }

  function move(from: number, to: number) {
    if (!enabled || !items[from] || !items[to] || from === to) return;
    const next = [...items];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    edit(next);
  }

  // 上传状态按图片键保存，撤销排序时仍复用已上传的资源，失败也不丢失本地成品。
  function updateUploads(next: ArtworkPick[]) {
    if (!enabled) {
      setFrames([{ items: next, autoPreview: false }]);
      setIndex(0);
      return;
    }
    const retained = new Set(frames.flatMap(entry => entry.items.map(item => item.key)));
    const statuses = new Map([...uploads].filter(([key]) => retained.has(key)));
    for (const { key, id, error } of next) statuses.set(key, { id, error });
    setUploads(statuses);
  }

  function reset() {
    setUploads(new Map());
    setFrames([{ items: [], autoPreview: false }]);
    setIndex(0);
    setCache(undefined);
    setError("");
  }

  return {
    items: uploads.size ? items.map(item => ({ ...item, ...uploads.get(item.key) })) : items,
    enabled, edit, move, reset, updateUploads, error, result,
    pending: preview && !result && !error,
    undo: index > 0 ? () => seek(index - 1) : undefined,
    redo: index + 1 < frames.length ? () => seek(index + 1) : undefined,
    generate: () => {
      if (locked() || items.length < 2) return;
      if (!preview) edit(items, true);
      else if (error) {
        setError("");
        setFrames(frames.map(entry => entry === frame ? { ...frame } : entry));
      }
    },
  };
}
