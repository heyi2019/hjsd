// 每次操作从 ERP 读取最新版本。队列状态变更在继续操作第三方页面前落库。
import { fromState, toState } from "./stateAdapter.mjs";
import { setSharedCapture } from "./queue.js";
import "./commandBridge.js";

setSharedCapture(goods => window.__stock(goods));

export async function run({ state, command }) {
  if (command.action === "publish" && command.payload.revision !== state.revision)
    return { ok: false, error: "发布队列已更新，请刷新并重新确认。" };
  const { flat, revision } = fromState(state);
  const areas = { local: flat, session: {} };
  let version = revision;
  let pending = Promise.resolve();
  window.__host = (method, args) => {
    if (!method.startsWith("storage.")) return window.__tabs(method, args);
    const area = areas[args.area];
    const keys = args.keys;
    if (method === "storage.get") {
      const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys ?? area);
      return Promise.resolve(structuredClone(Object.fromEntries(list.map(k =>
        [k, Object.hasOwn(area, k) ? area[k] : keys?.[k]]))));
    }
    if (method === "storage.set") Object.assign(area, structuredClone(args.items));
    if (method === "storage.remove") for (const k of [].concat(keys)) delete area[k];
    if (method === "storage.clear") for (const k of Object.keys(area)) delete area[k];
    if (args.area === "local") {
      pending = pending.then(async () => {
        version = await window.__save(toState(flat, version));
      });
    }
    return pending;
  };
  window.__yyxReport = (_, progress) => {
    pending = pending.then(() => window.__progress(progress));
  };
  try {
    const outcome = await window.__yyxCommand(command);
    await pending;
    return outcome;
  } finally {
    delete window.__host;
    delete window.__yyxReport;
  }
}
