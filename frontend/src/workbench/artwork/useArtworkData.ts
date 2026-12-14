import { useEffect, useState } from "react";
import { artworkRead } from "@/shared/api/artwork.api";
import { normalizeError } from "@/shared/api/client";

export function useArtworkData<T>(path: string, refresh = 0, poll = false) {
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
      try {
        const value = await artworkRead<T>(path, controller.signal);
        if (controller.signal.aborted) return;
        setData({ path, value, refresh });
        setError("");
      } catch (reason) {
        if (controller.signal.aborted) return;
        setError(normalizeError(reason).message);
        setData(undefined);
      }
      if (poll) timer = window.setTimeout(load, 6000);
    }
    document.addEventListener("visibilitychange", load);
    void load();
    return () => {
      request?.abort();
      document.removeEventListener("visibilitychange", load);
      window.clearTimeout(timer);
    };
  }, [path, refresh, poll]);
  return { data: data?.path === path ? data.value : undefined, error, refreshing: data?.path === path && data.refresh !== refresh };
}
