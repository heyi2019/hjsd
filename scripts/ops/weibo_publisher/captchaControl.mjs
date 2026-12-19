// 远程控制面板：把执行器浏览器里的第三方登录页"投"到 ERP，鼠标/键盘操作由真人实时转发。
// 登录态留在执行器 profile，登录完成即可采集；滑块验证码由真人拖拽，轨迹自然可过。
const LOGIN_URL = {
  merchant: "https://kejinlianmeng.com/u/login",
  weibo: "https://passport.weibo.com/sso/signin",
};

export function createCaptchaControl(context) {
  const pages = new Map(); // tabKey -> Playwright Page

  function findPage(platform) {
    const origin = new URL(LOGIN_URL[platform] || LOGIN_URL.merchant).origin;
    return context.pages().find(p => p.url().startsWith(origin));
  }

  async function open(platform) {
    const key = platform === "weibo" ? "weibo" : "merchant";
    let page = findPage(key);
    if (!page) {
      page = await context.newPage();
      await page.goto(LOGIN_URL[key], { waitUntil: "domcontentloaded" }).catch(() => {});
    } else if (!page.url().startsWith(LOGIN_URL[key])) {
      await page.goto(LOGIN_URL[key], { waitUntil: "domcontentloaded" }).catch(() => {});
    }
    await page.bringToFront().catch(() => {});
    pages.set(key, page);
    const vp = page.viewportSize() || { width: 1280, height: 800 };
    return { tabKey: key, url: page.url(), width: vp.width, height: vp.height };
  }

  function resolvePage(tabKey) {
    const page = pages.get(tabKey);
    if (!page || page.isClosed()) throw new Error("登录页已关闭，请重新打开。");
    return page;
  }

  async function snapshot(tabKey) {
    const page = resolvePage(tabKey);
    // 页面可能跳转（登录成功），截图当前状态并返回 URL 供前端判断。
    const buf = await page.screenshot({ type: "jpeg", quality: 70 });
    const vp = page.viewportSize() || { width: 1280, height: 800 };
    return { image: buf.toString("base64"), url: page.url(), width: vp.width, height: vp.height };
  }

  async function action(tabKey, action) {
    const page = resolvePage(tabKey);
    const { type } = action || {};
    switch (type) {
      case "click": {
        await page.mouse.click(Number(action.x), Number(action.y));
        return { ok: true };
      }
      case "drag": {
        const x1 = Number(action.x), y1 = Number(action.y);
        const x2 = Number(action.toX), y2 = Number(action.toY);
        await page.mouse.move(x1, y1);
        await page.mouse.down();
        // 分段移动模拟真人轨迹（滑块反自动化通常检测瞬时跳跃）。
        await page.mouse.move(x2, y2, { steps: Math.max(8, Number(action.steps) || 20) });
        await page.mouse.up();
        return { ok: true };
      }
      case "type": {
        await page.keyboard.type(String(action.text ?? ""), { delay: Number(action.delay) || 30 });
        return { ok: true };
      }
      case "key": {
        await page.keyboard.press(String(action.key || "Enter"));
        return { ok: true };
      }
      case "scroll": {
        await page.mouse.wheel(Number(action.deltaX) || 0, Number(action.deltaY) || 0);
        return { ok: true };
      }
      default:
        throw new Error("不支持的操作类型：" + type);
    }
  }

  return { open, snapshot, action };
}
