import { useEffect, useRef, useState } from "react";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { localChrome } from "../collection/chromeReader";
import { openLoginStream, type LoginChannel } from "@/shared/api/weiboLoginStream";
import { weiboWorkbenchApi, type LoginView, type LoginInput, type LoginPlatform, type LoginWindow } from "@/shared/api/weiboWorkbench.api";

export const names = { merchant: "氪金联盟", weibo: "微博" };

type Active = { target: LoginWindow; popup: Window | null; showHere: () => void; stop: () => void; send: (input: LoginInput) => void };

export function useOfficialLogin() {
  const local = localChrome();
  const [blocked, setBlocked] = useState<LoginPlatform | null>(null);
  const [active, setActive] = useState<Active | null>(null);
  const [image, setImage] = useState("");
  const [results, setResults] = useState<Partial<Record<LoginPlatform, boolean>>>({});
  const [checking, setChecking] = useState<LoginPlatform | null>(null);
  const [opening, setOpening] = useState<LoginPlatform | null>(null);
  const pendingRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const current = useRef<Active | null>(null);
  const session = useRequestSession("official");
  useEffect(() => () => current.current?.stop(), []);

  function makeTarget(platform: LoginPlatform): LoginWindow {
    return { platform, window: Array.from(crypto.getRandomValues(new Uint8Array(16)),
      n => n.toString(16).padStart(2, "0")).join("") };
  }

  async function check(platform: LoginPlatform) {
    if (current.current || pendingRef.current) return;
    pendingRef.current = true;
    setChecking(platform);
    setBlocked(null);
    setError("");
    const { token, signal } = session.startRead();
    try {
      const result = await weiboWorkbenchApi.loginView(makeTarget(platform), "status", undefined, signal);
      if (!session.isCurrent(token)) return;
      if (result.error || typeof result.loggedIn !== "boolean") throw new Error(result.error || "暂时无法确认登录状态");
      setResults(prev => ({ ...prev, [platform]: result.loggedIn }));
    } catch (err) {
      if (!session.isCurrent(token)) return;
      setResults(prev => ({ ...prev, [platform]: undefined }));
      setError(names[platform] + "：" + (err instanceof Error ? err.message : "状态检查失败"));
    } finally {
      pendingRef.current = false;
      if (session.isCurrent(token)) setChecking(null);
    }
  }

  async function openWebsite(platform: LoginPlatform) {
    if (current.current || pendingRef.current) return;
    pendingRef.current = true;
    setOpening(platform);
    setError("");
    setBlocked(null);
    const { token, signal } = session.startRead();
    try {
      await weiboWorkbenchApi.openWebsite(platform, signal);
    } catch (err) {
      if (session.isCurrent(token)) setError(err instanceof Error ? err.message : "无法打开 Google Chrome。");
    } finally {
      pendingRef.current = false;
      if (session.isCurrent(token)) setOpening(null);
    }
  }

  function start(platform: LoginPlatform, inline = false) {
    if (current.current || pendingRef.current) return;
    setBlocked(null);
    setError("");
    setReady(false);
    if (!window.isSecureContext) {
      setError("助手登录需要通过 HTTPS 访问 ERP。");
      return;
    }
    let popup = !inline ? window.open("about:blank", "_blank", "popup,width=1280,height=820,resizable=yes") : null;
    if (!inline && !popup) {
      setBlocked(platform);
      setError("浏览器阻止了登录窗口，请允许本站弹窗后重试。");
      return;
    }
    if (popup) {
      popup.opener = null;
      popup.document.title = names[platform] + "官网登录 · 微博助手";
      const popupHead = popup.document.head;
      document.head.querySelectorAll('link[rel="stylesheet"],style').forEach(el =>
        popupHead.appendChild(el.cloneNode(true)));
    }
    setResults(prev => ({ ...prev, [platform]: undefined }));
    const target = makeTarget(platform);
    const { token, signal } = session.startRead();
    const queue: LoginInput[] = [];
    let timer: number | undefined;
    let channel: LoginChannel | null = null;
    let watcher: number | undefined;
    let expiry: number | undefined;
    let moveTimer: number | undefined;
    let preview = "";
    let busy = false;
    let closed = false;
    const valid = () => !closed && session.isCurrent(token);
    const stop = (completed = false) => {
      if (closed) return;
      closed = true;
      const mounted = session.isCurrent(token);
      window.clearTimeout(timer);
      window.clearInterval(watcher);
      window.clearTimeout(expiry);
      if (moveTimer !== undefined) (popup || window).clearTimeout(moveTimer);
      channel?.close();
      if (preview) URL.revokeObjectURL(preview);
      queue.length = 0;
      session.invalidate();
      current.current = null;
      if (popup && !popup.closed) popup.close();
      if (!completed) void weiboWorkbenchApi.loginView(target, "close").catch(() => {});
      if (mounted) { setActive(null); setImage(""); }
    };
    const display = (response: LoginView) => {
      if (!valid()) return;
      if (popup?.closed) {
        if (response.image?.startsWith("blob:")) URL.revokeObjectURL(response.image);
        stop();
        return;
      }
      if (response.error) {
        setError(response.error);
        stop();
      } else if (response.loggedIn) {
        setResults(prev => ({ ...prev, [platform]: true }));
        stop(true);
      } else if (response.image || response.waiting) {
        if (preview) URL.revokeObjectURL(preview);
        preview = response.image?.startsWith("blob:") ? response.image : "";
        setReady(!!response.image);
        setImage(response.image || "");
      }
    };
    const pump = async (opening = false) => {
      if (!valid() || busy) return;
      if (popup?.closed) { stop(); return; }
      if (channel) {
        // 只有尚未发送的操作才可在断线后走 HTTP，不回放已交给浏览器的按键。
        while (queue.length && channel.send(queue[0])) queue.shift();
        return;
      }
      busy = true;
      window.clearTimeout(timer);
      try {
        const response = await weiboWorkbenchApi.loginView(target, opening ? "open" : "check", queue.shift(), signal);
        if (!valid()) return;
        display(response);
        if (opening && valid() && platform === "merchant") {
          channel = openLoginStream(target, () => void pump(), display, () => {
            channel = null;
            void pump();
          });
        }
      } catch (err) {
        if (!valid()) return;
        setError(err instanceof Error ? err.message : "登录窗口连接失败，请重新打开。");
        stop();
      } finally {
        busy = false;
        if (valid() && !channel) timer = window.setTimeout(() => void pump(), queue.length ? 0 : platform === "merchant" ? 650 : 1800);
      }
    };
    const send = (input: LoginInput) => {
      if (!valid()) return;
      // 只合并传输，按原顺序保留用户实际拖动的位置，按下和松开各自独立。
      if (input.pointer?.kind === "move") {
        const moves = queue[queue.length - 1]?.moves;
        const point = { ...input.pointer, kind: "move" as const };
        if (moves && moves.length < 32) moves.push(point);
        else queue.push({ moves: [point] });
        if (channel?.ready) {
          // 操作位于弹窗时使用弹窗自身的时钟，避免后台主标签页节流。
          if (moveTimer === undefined) moveTimer = (popup || window).setTimeout(() => {
            moveTimer = undefined;
            void pump();
          }, 20);
          return;
        }
      } else queue.push(input);
      void pump();
    };
    function showHere() {
      if (!valid() || !popup) return;
      if (moveTimer !== undefined) popup.clearTimeout(moveTimer);
      moveTimer = undefined;
      window.clearInterval(watcher);
      const previous = popup;
      popup = null;
      setActive({ target, popup, stop, send, showHere });
      previous.close();
      if (queue.length) void pump();
    }
    const job = { target, popup, stop, send, showHere };
    current.current = job;
    setActive(job);
    // 首个请求或轮询挂起时也要响应关窗，内嵌模式沿用同一登录期限。
    if (popup) watcher = window.setInterval(() => { if (popup?.closed) stop(); }, 500);
    expiry = window.setTimeout(() => {
      if (!valid()) return;
      setError("登录窗口已过期，请重新打开。");
      stop();
    }, 5 * 60_000);
    void pump(true);
  }

  return { active, blocked, checking, error, image, local, opening, openWebsite, ready, results, start, check };
}
