// vitest 入口会同时注册 matchers 并扩展 expect 的类型（jest-dom v7 提供 vitest.d.ts）
import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { act, cleanup, configure } from "@testing-library/react";
import { installStyleReads } from "@fixtures/shared/ui/computed-style";
import { resetTestBrowserState } from "@fixtures/shared/browser-state";

// 并行冷启动时按需加载的弹窗可能超过默认的 1 秒。只等到条件成立，单项显式时限仍优先。
configure({ asyncUtilTimeout: 5000 });

// jsdom 不加载浏览器默认表单样式；rc-textarea 计算自动高度时需要可解析的像素值。
const textareaDefaults = document.createElement("style");
textareaDefaults.textContent = "textarea { padding-top: 0px; padding-bottom: 0px; border-top-width: 0px; border-bottom-width: 0px; }";
document.head.appendChild(textareaDefaults);

// rc-trigger 在 jsdom 里偶尔会先执行弹层清理 effect，再拿到触发节点，
// 因而输出一条不会影响交互的 shadow-root 提示。只过滤这一条已知第三方
// 环境噪声，其他 console.error（包括业务异常）仍原样输出。
const originalConsoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  if (args.length === 1 && args[0] === "Warning: trigger element and popup element should in same shadow root.") return;
  originalConsoleError(...args);
};

// 两端保留定时器边界，中间四轮让出事件循环处理 MessageChannel，避免逐轮等待定时器。
async function flushUiTasks() {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < 4; i++) await new Promise<void>(resolve => setImmediate(resolve));
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}

// 静态提示实例跨用例复用。容器脱离了 body 也要销毁后续提示的自动关闭定时器。
let hasMessages = false;
let hasNotifications = false;
async function closeFeedback() {
  hasMessages ||= Boolean(document.querySelector(".ant-message"));
  hasNotifications ||= Boolean(document.querySelector(".ant-notification"));
  if (hasMessages || hasNotifications) {
    const { message, notification } = await import("antd");
    await act(async () => {
      if (hasMessages) message.destroy();
      if (hasNotifications) notification.destroy();
    });
  }
}

afterEach(async () => {
  await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 0)); });
  await closeFeedback();
  // 先卸载组件，避免卸载过程中的异步清理读到已重置的 API mock。
  cleanup();
  vi.resetAllMocks();
  installMatchMedia();
  resetTestBrowserState();
  // antd Table/rc-overflow 以及用例里未 await 的异步 setState 会在卸载后通过 React
  // 调度器的 MessageChannel（端口消息宏任务）排期一次 commit。jsdom 一拆除，commit
  // 阶段访问 window/document 就抛 `window is not defined` / `document ... is not defined
  // anymore`，Vitest 记为 unhandled error 并以 exit 1 判红（2026-11-05 CI 实测：测试
  // 全过仍红）。
  //
  // 这里用**多轮**宏任务 tick 给 MessageChannel 端口消息与晚触发的 setTimeout 回调留出
  // 在 jsdom 存活期内 flush 的机会：单 tick 在高负载下挡不住（第四轮 CI 仍是别的文件偶发），
  // 多轮 tick 把绝大多数残留 commit 挡在拆除之前。
  await act(async () => {
    await flushUiTasks();
  });
  // 卸载期间仍可能提交迟到的提示。先关闭提示，再移除不属于 RTL 的浮层。
  await closeFeedback();
  document.body.replaceChildren();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
});

// jsdom polyfills for APIs antd v5 touches during render/unmount.

// antd Upload 的图片预览会在 jsdom 中创建 canvas。jsdom 本身不实现 2D
// context，但这些组件测试只需要完成预览 Promise，不需要像素级绘制结果。
if (typeof HTMLCanvasElement !== "undefined") {
  HTMLCanvasElement.prototype.getContext = (() => ({
    drawImage: () => undefined,
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.toDataURL = (() => "data:image/png;base64,test-preview") as typeof HTMLCanvasElement.prototype.toDataURL;
}

// 保留可覆盖的视口查询。每次查询返回独立对象，监听方法无需逐次创建 mock。
function noop() {}
function installMatchMedia() {
  window.matchMedia = vi.fn((query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: noop,
    removeListener: noop,
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => true,
  }));
}
if (!window.matchMedia) installMatchMedia();

// ResizeObserver global (rc-resize-observer via rc-table)
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
global.ResizeObserver = global.ResizeObserver || ResizeObserverStub;

installStyleReads();

// 测试性能优化（2026-10-19）：禁用 @ant-design/cssinjs 的样式注入与哈希计算。
// 背景：antd v5 每次 renderLight 都会把整页样式以 <style> 注入 jsdom head，
// 且 useStyleRegister 要算 :where 选择器哈希——这是 jsdom 下每挂载 ~8s 的主因
// （实测占 OrdersPage 全文件 ~100s 的 92%）。jsdom 只验证 DOM 结构/交互，
// 计算样式由 ui_guards（lint 期）+ agent-browser（真机）把关，测试层不需要真实样式。
// 安全性：antd 静态 class（如 ant-alert / ant-tabs-tab）由组件直接应用，不依赖 cssinjs，
// 因此 .ant-* 类选择器断言照常生效；仅跳过 <style> 注入与哈希计算。
// 影响：全量 test:full 301.87s → 59.32s（~5.1×），OrdersPage 12 用例 ~101s → ~8s（~12×），零回归。
vi.mock("@ant-design/cssinjs", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    StyleProvider: ({ children }: { children?: unknown }) => children ?? null,
    useStyleRegister: () => [(node: unknown) => node, "css-mock-hash"],
    extractStyle: () => "",
    createCache: () => ({}) as unknown,
  };
});
