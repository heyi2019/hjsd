const site = "https://kejinlianmeng.com";
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function merchantTabs(path) {
  const tabs = await chrome.tabs.query({ url: site + path + "*" });
  return tabs.filter(t => new URL(t.url).origin === site).sort((a,b) => b.lastAccessed - a.lastAccessed);
}

export async function waitForPage(id, origin) {
  for (let i = 0; i < 80; i++) {
    const tab = await chrome.tabs.get(id);
    if (!tab.pendingUrl && tab.status === "complete" && tab.url?.startsWith(origin + "/")) return tab;
    await delay(200);
  }
  throw new Error("页面加载超时，请核对网站连接和浏览器权限。");
}

// 仅在官方登录页内执行。手机号与短信码不经过 ERP、扩展存储、日志或剪贴板。
export async function submitForm(phone, otp, agreed) {
  if (location.origin !== "https://kejinlianmeng.com" || location.pathname !== "/u/login") return false;
  const findForm = () => [...document.forms].find(f => f.querySelector(".Login__protocol") && f.innerText.includes("手机号"));
  for (let i=0; i<25 && !findForm(); i++) await new Promise(done=>setTimeout(done,200));
  const form = findForm();
  if (!form) return false;
  const field = name => [...form.querySelectorAll(".el-form-item")].find(i => i.innerText.trim().replace(/^[*＊]\s*/, "").startsWith(name))?.querySelector('input[type="number"]');
  const button = name => [...form.querySelectorAll("button")].find(b => b.innerText.trim() === name);
  const fill = (input, value) => {
    input.value = value;
    input.dispatchEvent(new Event("input", {bubbles:true}));
    input.dispatchEvent(new Event("change", {bubbles:true}));
  };
  const tel = field("手机号");
  const code = field("验证码");
  if (!tel || !code) return false;
  if (!otp) {
    const sms = button("发送验证码");
    if (!sms || sms.disabled) return "请等待官网验证码倒计时结束。";
    fill(tel, phone);
    await Promise.resolve();
    sms.click();
    return "sms";
  }
  if (tel.value !== phone) return "手机号与短信请求不一致，请重新获取验证码。";
  const protocol = form.querySelector(".Login__protocol .img-check");
  const login = button("登录");
  if (!agreed || !protocol || !login || login.disabled) return "请在官网核对登录协议和表单。";
  if (protocol.classList.contains("normal")) protocol.click();
  fill(code, otp);
  await Promise.resolve();
  if (form.querySelector(".Login__protocol .img-check.normal")) return "请在官网手动勾选协议。";
  login.click();
  return "login";
}

export function bindLogin(action) {
  const $ = id => document.getElementById(id);
  let session;
  let retryAt = 0;
  $("sms").onclick = () => action(async () => {
    const phone = $("phone").value.trim();
    if (!/^1\d{10}$/.test(phone)) throw new Error("请输入 11 位手机号。");
    if (Date.now() < retryAt) throw new Error("请稍后再获取验证码。");
    const existing = (await merchantTabs("/u/login")).find(t => new URL(t.url).pathname === "/u/login");
    const tab = existing || await chrome.tabs.create({url:"about:blank",active:false});
    if (!existing) await chrome.tabs.update(tab.id,{url:site+"/u/login"});
    await waitForPage(tab.id, site);
    const [reply] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:submitForm,args:[phone,"",false]});
    if (reply?.result !== "sms") throw new Error(reply?.result || "未找到官网短信登录页，请检查是否已登录。");
    session = {tabId:tab.id, documentIds:[reply.documentId]};
    retryAt = Date.now() + 60000;
    return "已点击官网发送验证码。若需安全验证，请在氪金联盟标签页完成。";
  });
  $("signin").onclick = () => action(async () => {
    if (!$("agree").checked) throw new Error("请阅读并确认氪金联盟的协议和隐私条款。");
    if (!session) throw new Error("请先获取验证码。");
    const otp = $("otp").value.trim();
    if (!/^\d{4,8}$/.test(otp)) throw new Error("请输入短信中的数字验证码。");
    const scope = session;
    $("otp").value = "";
    const [reply] = await chrome.scripting.executeScript({
      target:scope,func:submitForm,args:[$("phone").value.trim(),otp,true],
    }).catch(() => []);
    if (reply && reply.result !== "login") throw new Error(reply.result || "登录表单已变化，请在官网核对。");
    for (let i=0; i<30; i++) {
      await delay(250);
      const tab = await chrome.tabs.get(scope.tabId);
      if (tab.status === "complete" && new URL(tab.url || "about:blank").origin === site &&
          !tab.url.startsWith(site+"/u/login")) {
        $("phone").value = "";
        $("agree").checked = false;
        session = undefined;
        await chrome.tabs.update(tab.id, {active:true});
        return "已离开登录页，请在后台打开账号列表，筛选后返回采集。";
      }
    }
    await chrome.tabs.update(scope.tabId,{active:true});
    return "官网尚未确认登录，请在官网查看验证码或安全验证提示。";
  });
}
