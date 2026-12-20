// 只操作新打开的超话标签页。预填与最终点击分开，便于在点击之前持久化待核对状态。
async function composer(action, target, copy, images, sync, deadline) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const visible = el => el?.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const button = (root, pattern) => {
    const matches = all(root, 'button,[role="button"],a,span,div').filter(el =>
      pattern.test(el.innerText?.trim()) && !el.querySelector("button, a, span, div"));
    return matches.length === 1 && (matches[0].closest('button,[role="button"],a') || matches[0]);
  };
  const guard = () => {
    if (location.origin.replace("www.", "") + location.pathname.replace(/\/$/, "") !== target)
      throw new Error("页面跳转，请检查登录和超话链接。");
    const guest = all(document, "a").some(el => el.innerText.trim() === "登录");
    const prompts = all(document, '[role="alert"],[role="alertdialog"],[role="dialog"],[class*="modal"],[class*="verify"]');
    if (prompts.some(el => el.innerText.includes("关注超话后才能发帖")))
      throw new Error("微博提示关注超话后才能发帖，请核对登录账号和关注状态。");
    if (guest || prompts.some(el => /请先登录|登录后才|扫码登录|安全验证|请输入验证码|完成验证|访问频繁|操作频繁|账号异常/.test(el.innerText)))
      throw new Error("请在微博页面完成登录或验证后继续。");
  };
  const wait = async (read, message, seconds = 10) => {
    const until = Date.now() + seconds * 1000;
    do {
      guard();
      const result = read();
      if (result) return result;
      await sleep(200);
    } while (Date.now() < until);
    throw new Error(message);
  };
  const dialogSelector = 'dialog,[role="dialog"],.woo-modal-main,.woo-dialog-main,[class*="Dialog_wrap"],[class*="Modal_wrap"]';
  const editor = () => {
    const list = all(document, dialogSelector).flatMap(root =>
      all(root, 'textarea,[contenteditable="true"]'));
    return new Set(list).size === 1 && list[0];
  };
  const read = field => field.value ?? field.innerText;
  // 只看站点反馈控件，排除帖子、评论和编辑框里的同名文字。
  const feedback = () => all(document, '[role="alert"],[role="status"],[role="alertdialog"],[class*="woo-toast"],[class*="Toast_"],[class*="toast_"],[aria-live="assertive"]')
    .filter(el=>!el.closest('article,[role="article"],[contenteditable="true"],textarea,nav'))
    .map(el=>el.innerText?.trim()).filter(Boolean);
  const success = messages => messages.some(text=>/^(发布成功|发送成功|发帖成功)[！!。]?$/.test(text));
  const rejection = messages => messages.find(text=>/发布失败|发送失败|发帖失败|禁止发布|无权发帖|内容重复|重复发布|正在审核|审核中|字数超限|已超出\s*\d+\s*字/.test(text));
  try {
    guard();
    if (action === "fill") {
      if (editor()) throw new Error("微博已有编辑框，请核对是否有未发布的内容。");
      const open = await wait(() => {
        const entries = all(document, '[class*="_publish_btn_"]').filter(el =>
          el.innerText.trim() === "发帖" && !el.closest("article,nav"));
        if (entries.length !== 1 || !document.title.includes("超话")) return null;
        if (target.endsWith("797f77be9d9061fef217bea864bf8586") && !document.title.includes("王者荣耀交易超话"))
          throw new Error("当前页面与王者荣耀交易超话不一致。");
        return entries[0];
      }, "未找到唯一的超话发帖入口，请核对页面。");
      open.click();
    }
    const field = action === "fill" ? await wait(editor, "未找到唯一的微博发帖弹窗。") : editor();
    if (!field) throw new Error("发帖窗口已变化。");
    const root = field.closest(dialogSelector);
    const topic = root.querySelector(".wbpro-layer-tit-text [class*='_stitle_']")?.innerText.trim();
    const tag = "#" + topic + "[超话]#";
    const verifyDestination = () => {
      guard();
      if (!topic || !document.title.startsWith(topic + "超话") ||
          root.querySelector(".wbpro-layer-tit-text [class*='_stitle_']")?.innerText.trim() !== topic)
        throw new Error("发帖弹窗与目标超话不一致，已停止。");
      const labels = all(root, "label").filter(label => label.innerText.trim() === "同步到微博");
      const checkbox = labels.length === 1 && labels[0].querySelector('input[type="checkbox"]');
      if (!checkbox || checkbox.disabled) throw new Error("无法核对同步到微博选项，已停止。");
      return checkbox;
    };
    const checkbox = verifyDestination();
    const fileSelector = 'input[type="file"][accept*="image"][multiple]';
    const photos = () => all(root, 'img.preview,[class*="preview"] img,[class*="_picbed_"] img,[class*="_pic_"] img,img[src^="blob:"]')
      .filter(img => img.complete && img.naturalWidth > 0 && img.alt !== "定时微博");
    const expectedText = action === "fill" ? tag + "\n" + copy : copy;
    const checkWindow = () => {
      if (verifyDestination().checked !== sync) throw new Error("同步到微博选项发生变化，已暂停。");
      if (/上传失败|图片异常|发布失败|禁止发布|无权发帖/.test(root.innerText)) throw new Error("微博提示上传或发帖失败，请检查页面。");
      const current = editor();
      if (!current || current.closest(dialogSelector) !== root) throw new Error("发帖窗口已变化。");
      return current;
    };
    const uploaded = () => {
      const pictures = photos();
      // 微博先展示本机临时图，上传完成后才换为远程缩略图。
      return pictures.length === images.length &&
        pictures.every(img => !img.matches(".woo-picture-img") || /^https?:/.test(img.currentSrc || img.src)) &&
        !/上传中|正在上传/.test(root.innerText) && !all(root,'[role=progressbar],.woo-spinner').length;
    };
    const ready = () => {
      if (read(checkWindow()) !== expectedText) throw new Error("正文已变化，未覆盖，请核对。");
      const send = button(root, /^(发布|发送|发帖)$/);
      return uploaded() && send && !send.disabled && send.getAttribute("aria-disabled") !== "true" && send;
    };
    if (action === "fill") {
      if (read(field).trim() !== tag) throw new Error("默认超话标签不匹配或已有草稿，未覆盖。");
      const inputs = root.querySelectorAll(fileSelector);
      if (inputs.length !== 1) throw new Error("未找到唯一的图片上传入口。");
      const file = inputs[0];
      if (file.files.length || photos().length) throw new Error("检测到已有配图，请先核对草稿。");
      if (checkbox.checked !== sync) {
        checkbox.click();
        await wait(() => verifyDestination().checked === sync, "微博同步设置未生效，已停止。", 2);
      }
      if (!root.contains(file) || file.files.length || photos().length || read(checkWindow()).trim() !== tag)
        throw new Error("上传前发帖内容或同步选项发生变化。");
      const transfer = new DataTransfer();
      for (const [index, data] of images.entries()) {
        const bytes = Uint8Array.from(atob(data.split(",")[1]), c => c.charCodeAt(0));
        const png = data.startsWith("data:image/png");
        transfer.items.add(new File([bytes], (index + 1) + (png ? ".png" : ".jpg"), { type: png ? "image/png" : "image/jpeg" }));
      }
      let edited = false;
      const trackEdit = event => {
        if (event.isTrusted && event.target.closest('textarea,[contenteditable="true"]')) edited = true;
      };
      root.addEventListener("beforeinput", trackEdit, true);
      root.addEventListener("input", trackEdit, true);
      try {
        file.files = transfer.files;
        file.dispatchEvent(new Event("change", { bubbles: true }));
        let writes = 0, stableSince = 0;
        // 上传会重建编辑框。每次取当前节点，只在剩余默认超话标签时补写一次。
        await wait(() => {
          const current = checkWindow();
          const text = read(current);
          if (edited || (text.trim() !== tag && (!writes || text !== expectedText)))
            throw new Error("正文已被编辑，未覆盖，请核对。");
          if (!uploaded()) { stableSince = 0; return false; }
          if (text.trim() === tag) {
            if (writes >= 2) throw new Error("微博反复重置正文，请检查草稿。");
            current.focus();
            if (current !== checkWindow() || edited || read(current).trim() !== tag)
              throw new Error("编辑框或正文已变化，已暂停。");
            if (current instanceof HTMLTextAreaElement) {
              Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(current, expectedText);
            } else {
              current.innerText = expectedText;
            }
            current.dispatchEvent(new InputEvent("input", {
              bubbles:true, composed:true, inputType:"insertText", data:expectedText,
            }));
            writes++;
            stableSince = 0;
            return false;
          }
          if (!ready()) { stableSince = 0; return false; }
          stableSince ||= Date.now();
          return Date.now()-stableSince >= 1000;
        }, "文案、上传张数或发布按钮未就绪，请在微博核对。", 45);
        return { text: expectedText };
      } finally {
        root.removeEventListener("beforeinput", trackEdit, true);
        root.removeEventListener("input", trackEdit, true);
      }
    }
    const send = ready();
    guard();
    const existing = feedback();
    if (!send || read(field) !== copy || success(existing) || rejection(existing) || !send.isConnected || !root.contains(send))
      throw new Error("发布前内容或页面状态发生变化。");
    if (deadline && Date.now()>deadline) throw new Error("已错过预约时间，未点击发送。");
    send.click();
    await wait(() => {
      const messages = feedback();
      const reason = rejection(messages);
      if (reason) throw new Error("微博提示「"+reason.slice(0,100)+"」，请核对发帖记录，ERP 不会自动重发。");
      return !editor() && success(messages);
    }, "未看到明确的发布成功提示。请核对超话发帖记录，ERP 不会自动重发。", 7);
    return { sent: true };
  } catch (error) {
    return { error: error.message };
  }
}

export async function openWeiboPage(target, active = true) {
  const tab = await chrome.tabs.create({ url: "about:blank", active });
  await chrome.tabs.update(tab.id, { url: target });
  const until = Date.now() + 30000;
  while (true) {
    const current = await chrome.tabs.get(tab.id);
    if (current.status === "complete" && !current.pendingUrl) {
      if (!current.url) throw new Error("请检查微博登录、验证页面或浏览器网站权限。");
      if (current.url !== "about:blank") return current;
    }
    if (Date.now() > until) throw new Error("微博页面加载超时，请重试。");
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

export async function prepare(target, copy, images, sync, {beforeFill,background}) {
  const tab = await openWeiboPage(target, !background);
  if (beforeFill) await beforeFill({tabId:tab.id});
  const run = async (args, documentId) => {
    const scope = { tabId: tab.id };
    if (documentId) scope.documentIds = [documentId];
    const [execution] = await chrome.scripting.executeScript({ target: scope, func: composer, args });
    if (!execution?.result || execution.result.error) throw new Error(execution?.result?.error || "微博页面已关闭或刷新。");
    return execution;
  };
  const filled = await run(["fill", target, copy, images, sync]);
  const send = async deadline => {
    const response = await run(["send", target, filled.result.text, images.map(() => null), sync, deadline ?? null], filled.documentId);
    if (!response.result.sent) throw new Error("未收到发布回执。");
  };
  return {send, target:{tabId:tab.id, documentIds:[filled.documentId]}};
}
