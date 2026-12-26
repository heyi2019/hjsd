import { useEffect, useRef, useState } from "react";
import { artworkSettings as request, type Connection, type Device, type ModelConfig, type Settings } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";

export function useArtworkConfiguration(onChanged?: () => void) {
  const [settings, setSettings] = useState<Settings>();
  const [devices, setDevices] = useState<Device[]>([]);
  const [mode, setMode] = useState<ModelConfig["mode"]>("CLOUD");
  const [editing, setEditing] = useState<ModelConfig | "new">();
  const [changing, setChanging] = useState<number>();
  const [testing, setTesting] = useState<number>();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const session = useRequestSession("config");
  const cancelWait = useRef<(() => void) | null>(null);
  const { run, pending, error } = useAsyncAction();

  function load() {
    const token = session.start();
    void run(async () => {
      const [config, list] = await Promise.all([request<Settings>("configuration"), request<Device[]>("devices")]);
      if (!session.isCurrent(token)) return;
      setSettings(config);
      setMode("CLOUD");
      setDevices(list);
    });
  }
  useEffect(() => {
    let live = true;
    queueMicrotask(() => { if (live) load(); });
    return () => {
      live = false;
      cancelWait.current?.();
    };
  }, [session, run]);

  function toggleModel(item: ModelConfig) {
    if (pending || editing) return;
    const token = session.start();
    void run(async () => {
      setMessage("");
      setTesting(undefined);
      setChanging(item.id);
      const next = await request<Settings>("models/" + item.id + "/status", { enabled: !item.enabled }, "PUT");
      if (!session.isCurrent(token)) return;
      setSettings(next);
      onChanged?.();
      setMessage(item.model + (item.enabled ? " 已停用" : " 已恢复"));
    });
  }

  function refreshDevices() {
    if (pending) return;
    const token = session.start();
    void run(async () => {
      const list = await request<Device[]>("devices");
      if (session.isCurrent(token)) setDevices(list);
    });
  }

  function update(path: string, data: object, model?: ModelConfig) {
    const token = session.start();
    void run(async () => {
      setMessage("");
      setCode("");
      setChanging(undefined);
      setTesting(model?.id);
      const result = await request<{ code?: string; id?: number }>(model ? "tests?config_id=" + model.id : path, data);
      if (!session.isCurrent(token)) return;
      if (path === "tests") {
        for (let n = 0; n < 60; n++) {
          await new Promise<void>(resolve => {
            const timer = window.setTimeout(resolve, 2000);
            cancelWait.current = () => { window.clearTimeout(timer); resolve(); };
          });
          cancelWait.current = null;
          if (!session.isCurrent(token)) return;
          const check = await request<Connection>("tests/" + result.id);
          if (!session.isCurrent(token)) return;
          if (check.status === "FAILED" || check.status === "SUCCEEDED") {
            setMessage(check.error || check.result.summary || "测试已结束"); return;
          }
        }
        setMessage("尚未收到执行端结果，请检查服务状态"); return;
      }
      if (result.code) setCode(result.code);
      const list = await request<Device[]>("devices");
      if (session.isCurrent(token)) { setDevices(list); onChanged?.(); }
    });
  }
  return {
    settings, setSettings, devices, mode, setMode, editing, setEditing, changing, testing, setTesting,
    name, setName, code, setCode, message, setMessage, pending, error, toggleModel, refreshDevices,
    update
  };
}
