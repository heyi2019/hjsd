import { needsTeamHeader } from "./teamSelection";
import { ACCESS_TOKEN_KEY, API_BASE, currentDevUser } from "./client";
import type { LoginInput, LoginView, LoginWindow } from "./weiboWorkbench.api";

export interface LoginChannel {
  ready: boolean;
  send: (input: LoginInput) => boolean;
  close: () => void;
}

// 必须先由已鉴权的 HTTP 请求打开窗口。连接只用于同源的氪金联盟登录页。
export function openLoginStream(target: LoginWindow, onReady: () => void,
  onView: (view: LoginView) => void, onFallback: () => void): LoginChannel | null {
  // WebSocket 不能携带自定义请求头，多团队沿用带团队头的 HTTP 通道。
  if (needsTeamHeader()) return null;
  const local = import.meta.env.DEV && ["http://127.0.0.1:5188", "http://localhost:5188"].includes(location.origin);
  if (target.platform !== "merchant" || !window.WebSocket || (!local && location.protocol !== "https:")) return null;
  const url = new URL(local ? "/api" : API_BASE, location.href);
  if (url.origin !== location.origin) return null;
  const token = local ? null : localStorage.getItem(ACCESS_TOKEN_KEY);
  if (!local && !token) return null;
  url.protocol = local ? "ws:" : "wss:";
  url.pathname = url.pathname.replace(/\/$/, "") + "/workbench/weibo/commands/login-stream";
  url.search = url.hash = "";
  let socket: WebSocket;
  try { socket = new WebSocket(url); } catch { return null; }
  let timer: number;
  let closed = false;
  const channel: LoginChannel = {
    ready: false,
    send(input) {
      if (closed || !channel.ready || socket.readyState !== WebSocket.OPEN) return false;
      if (socket.bufferedAmount > 65536) {
        onView({ error: "网络拥堵，请重新打开登录窗口。" });
        return false;
      }
      socket.send(JSON.stringify(input));
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      window.clearTimeout(timer);
      socket.close();
    },
  };
  function fallback() {
    if (closed) return;
    channel.close();
    onFallback();
  }
  function arm(ms: number) {
    window.clearTimeout(timer);
    timer = window.setTimeout(fallback, ms);
  }
  arm(3500);
  socket.onopen = () => {
    if (!closed) socket.send(JSON.stringify({ window: target.window, token, devUser: local ? currentDevUser() : null }));
  };
  socket.onclose = socket.onerror = fallback;
  socket.onmessage = event => {
    if (closed) return;
    arm(12000);
    if (event.data instanceof Blob) {
      const image = URL.createObjectURL(new Blob([event.data], { type: "image/jpeg" }));
      onView({ image });
      if (!closed && socket.readyState === WebSocket.OPEN) socket.send('{"ack":true}');
      return;
    }
    try {
      const data = JSON.parse(event.data);
      if (data.ready) {
        channel.ready = true;
        onReady();
      } else if (!data.alive) onView(data);
    } catch { fallback(); }
  };
  return channel;
}
