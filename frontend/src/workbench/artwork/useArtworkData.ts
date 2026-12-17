import { useEffect, useState } from "react";
import { artworkRead } from "@/shared/api/artwork.api";
import { normalizeError } from "@/shared/api/client";

export function artworkJobActive(status: string) {
  return ["PENDING", "RUNNING", "WAITING_DEVICE"].includes(status);
}

export function useArtworkData<T>(path: string, refresh = 0, nextPoll?: (value?: T) => number | null) {
  const [data, setData] = useState<{ path: string; value: T; refresh: number }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let request: AbortController | undefined;
    let timer: number | undefined;
    async function load() {
      request?.abort();
      window.clearTimeout(timer);
      if (document.hidden) return;
      const controller = new AbortController();
      request = controller;
      let delay: number | null | undefined;
      try {
        const value = await artworkRead<T>(path, controller.signal);
        if (controller.signal.aborted) return;
        setData({ path, value, refresh });
        setError("");
        delay = nextPoll?.(value);
      } catch (reason) {
        if (controller.signal.aborted) return;
        setError(normalizeError(reason).message);
        setData(undefined);
        delay = nextPoll?.();
      }
      if (delay != null) timer = window.setTimeout(load, delay);
    }
    document.addEventListener("visibilitychange", load);
    void load();
    return () => {
      request?.abort();
      document.removeEventListener("visibilitychange", load);
      window.clearTimeout(timer);
    };
  }, [path, refresh, nextPoll]);
  return { data: data?.path === path ? data.value : undefined, error, refreshing: data?.path === path && data.refresh !== refresh };
}
