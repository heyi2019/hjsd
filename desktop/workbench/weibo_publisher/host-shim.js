// chrome API 兼容层：让原扩展模块在普通页面里运行，不必加载为浏览器扩展。
// 所有能力经 window.__host(method, args) 代理到 ERP 后端（Playwright）。
// 注入时机必须在任何业务模块之前（addInitScript）。
(() => {
  if (window.__yyxChromeShimInstalled) return;
  window.__yyxChromeShimInstalled = true;

  const host = (method, args) => window.__host(method, args || {});

  // storage.get/set/remove 同时支持「回调」与「Promise」两种调用形态。
  // 扩展原代码两者都在用，签名与 chrome.storage 保持一致。
  const makeArea = area => ({
    get(keys, callback) {
      const p = host("storage.get", { area, keys });
      if (typeof callback === "function") { p.then(callback); return; }
      return p;
    },
    set(items, callback) {
      const p = host("storage.set", { area, items });
      if (typeof callback === "function") { p.then(() => callback()); return; }
      return p;
    },
    remove(keys, callback) {
      const p = host("storage.remove", { area, keys });
      if (typeof callback === "function") { p.then(() => callback()); return; }
      return p;
    },
    clear(callback) {
      const p = host("storage.clear", { area });
      if (typeof callback === "function") { p.then(() => callback()); return; }
      return p;
    },
  });

  const changeListeners = new Set();
  window.addEventListener("yyx:storage-changed", event => {
    for (const listener of changeListeners) listener(event.detail.changes, event.detail.area);
  });

  // runtime 消息在页面内闭环：erpConnection 监听、queue 发货源核对。
  // Chrome 语义：监听器返回 true 表示将异步调用 respond；sendMessage 收敛第一个 respond 的结果。
  const messageListeners = new Set();

  const chrome = {
    storage: {
      local: makeArea("local"),
      session: makeArea("session"),
      onChanged: {
        addListener(fn) { changeListeners.add(fn); },
        removeListener(fn) { changeListeners.delete(fn); },
        hasListener(fn) { return changeListeners.has(fn); },
      },
    },
    scripting: {
      // func 以字符串注入到目标 tab（Playwright page.evaluate）。
      executeScript(injection) {
        const tabId = injection.target?.tabId;
        const func = injection.func;
        const fnSource = typeof func === "function" ? func.toString() : func;
        return host("scripting.executeScript", {
          tabId, fnSource, args: injection.args || [], allFrames: !!injection.target?.allFrames, frameIds: injection.target?.frameIds,
          documentIds: injection.target?.documentIds,
        });
      },
    },
    tabs: {
      create(props) { return host("tabs.create", props); },
      get(id) { return host("tabs.get", { id }); },
      getCurrent() { return host("tabs.getCurrent", {}); },
      query(info) { return host("tabs.query", { info }); },
      update(id, props) { return host("tabs.update", { id, props }); },
      remove(id) { return host("tabs.remove", { id }); },
      sendMessage(id, message, options) { return host("tabs.sendMessage", { id, message, options }); },
    },
    runtime: {
      id: "yyx-local-host",
      getURL(path) { return host("runtime.getURL", { path }); },
      getManifest() { return { version: "0.8.1" }; },
      sendMessage(message) {
        return new Promise(resolve => {
          let settled = false;
          const respond = value => { if (!settled) { settled = true; resolve(value); } };
          const sender = { id: chrome.runtime.id, url: location.href };
          let asyncReply = false;
          for (const listener of [...messageListeners]) {
            const ret = listener(message, sender, respond);
            if (ret === true) asyncReply = true;
            else if (ret !== undefined && !settled) { settled = true; resolve(ret); }
          }
          if (!settled && !asyncReply) resolve(undefined);
        });
      },
      onMessage: {
        addListener(fn) { messageListeners.add(fn); },
        removeListener(fn) { messageListeners.delete(fn); },
        hasListener(fn) { return messageListeners.has(fn); },
      },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
    },
    alarms: {
      create(name, info) { return host("alarms.create", { name, info }); },
      clear(name) { return host("alarms.clear", { name }); },
      getAll(callback) {
        const p = host("alarms.getAll", {});
        if (typeof callback === "function") { p.then(callback); return; }
        return p;
      },
      onAlarm: { addListener() {}, removeListener() {} },
    },
    downloads: {
      download(props) { return host("downloads.download", props); },
    },
    action: {
      onClicked: { addListener() {} },
    },
  };
  Object.defineProperty(window, "chrome", { value: chrome, configurable: false, writable: false });
})();
