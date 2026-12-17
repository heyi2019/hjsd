import type { InternalAxiosRequestConfig } from "axios";

/** 仅存请求键与指纹。服务端对完整请求体再作摘要校验，指纹冲突也不能变更原草稿。 */
export type DraftRequest = InternalAxiosRequestConfig & {
  draftSlot?: string;
  retryAfterRollback?: boolean;
  draftSession?: () => boolean;
};

const prefix = "hj.pending-write.";
const ttl = 7 * 24 * 60 * 60 * 1000;
const volatileDrafts = new Map<string, string>();
type AskDuplicate = (message: string) => Promise<boolean>;
let askDuplicate: AskDuplicate | undefined;

export function registerDuplicatePrompt(prompt: AskDuplicate) {
  askDuplicate = prompt;
  return () => { if (askDuplicate === prompt) askDuplicate = undefined; };
}

export function confirmDuplicatePayment(message: string) {
  return askDuplicate?.(message) ?? Promise.resolve(false);
}

function fingerprint(input: string) {
  // 局域网 HTTP 无 crypto.subtle，这里只做本机索引，不作为授权或服务端幂等凭证。
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b ^ c, 2246822519);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

function expired(value: string) {
  const timestamp = Number(value.slice(0, value.indexOf(":")));
  return !(timestamp > 0 && timestamp <= Date.now() && Date.now() - timestamp < ttl);
}

function cleanExpiredDrafts() {
  for (const [slot, value] of volatileDrafts) if (expired(value)) volatileDrafts.delete(slot);
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const slot = localStorage.key(i);
      if (slot?.startsWith(prefix) && expired(localStorage.getItem(slot) ?? "")) remove(slot);
    }
  } catch { /* 浏览器禁用存储 */ }
}

function read(slot: string) {
  let saved: string | null = null;
  try { saved = localStorage.getItem(slot); } catch { /* 受限浏览器沿用内存草稿 */ }
  return saved ?? volatileDrafts.get(slot);
}

function remove(slot: string) {
  volatileDrafts.delete(slot);
  try { localStorage.removeItem(slot); } catch { /* 浏览器禁用存储 */ }
}

export function newDraftKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function prepareWrite(config: DraftRequest, session: () => boolean) {
  const path = config.url ?? "";
  const method = config.method?.toLowerCase();
  if (method !== "post" && method !== "put" && method !== "patch") return;
  const confirmation = path.endsWith("/confirmation");
  const target = path.replace(/\/confirmation$/, "");
  const supplied = config.headers.get("Idempotency-Key");
  const auto = method === "post" && /^\/(customers|counterparties|leads|wechat\/conversations\/\d+\/analyses)$/.test(target);
  if (!supplied && !auto) return;
  let body: string;
  if (config.data instanceof FormData) {
    // 预检版本已绑定文件业务内容、导入选项和原始快照。服务器另核完整文件摘要。
    const revision = config.data.get("expected_revision");
    if (target !== "/order-imports/execute" || !revision) return;
    const file = config.data.get("file");
    body = JSON.stringify([revision, file instanceof File ? [file.name, file.size] : null]);
  } else {
    body = typeof config.data === "string" ? config.data : JSON.stringify(config.data);
  }
  cleanExpiredDrafts();
  const owner = config.headers.get("Authorization") || config.headers.get("X-Dev-User");
  const slot = prefix + fingerprint(JSON.stringify([config.baseURL, owner, method, target, body]));
  const saved = read(slot);
  const previous = saved && !expired(saved) ? saved.slice(saved.indexOf(":") + 1) : undefined;
  const key = previous || String(supplied || newDraftKey());
  config.headers.set("Idempotency-Key", key);
  config.draftSlot = slot;
  config.draftSession = session;
  if (confirmation || previous) return;
  const value = Date.now() + ":" + key;
  try { localStorage.setItem(slot, value); } catch { volatileDrafts.set(slot, value); }
}

export function finishWrite(config: DraftRequest | undefined) {
  const slot = config?.draftSlot;
  if (slot && read(slot)?.endsWith(":" + config.headers.get("Idempotency-Key"))) remove(slot);
}
