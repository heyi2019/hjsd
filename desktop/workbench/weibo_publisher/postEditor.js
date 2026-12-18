import { matchesListing } from "./listingIdentity.js";
import { openWeiboPage } from "./weibo.js";

// 只在原帖详情页定位本人文章的菜单。先读取正文供扩展核对，随后在同一文档复查。
async function inspectOrOpen(target, previous) {
  const visible = (root, selector) => [...root.querySelectorAll(selector)]
    .filter(el=>el.getClientRects().length && getComputedStyle(el).visibility==="visible");
  const path = link => link.origin===location.origin ? link.pathname.replace(/\/$/,"") : "";
  const uid = target.split("/")[1];
  const dialog = 'dialog,[role="dialog"],.woo-modal-main';
  const wait = async (read, error) => {
    const end = Date.now()+8000;
    do {
      if (location.origin!=="https://weibo.com" || path(location)!==target)
        throw new Error("原帖页面已跳转，请检查登录状态。");
      const result = read();
      if (result) return result;
      await new Promise(done=>setTimeout(done,200));
    } while (Date.now()<end);
    throw new Error(error);
  };
  const locate = () => {
    const nav = visible(document,'nav a[href],[role="navigation"] a[href],.woo-top-nav a[href]')
      .filter(a=>!a.closest('article,aside,'+dialog));
    const accounts = new Set(nav.map(a=>path(a).match(/^\/u\/(\d+)$/)?.[1]).filter(Boolean));
    if (!accounts.size) return null;
    if (accounts.size!==1 || !accounts.has(uid)) throw new Error("当前登录账号与原帖作者不一致。");
    const articles = visible(document,"article").filter(card=>{
      if (card.parentElement.closest("article,aside,blockquote,"+dialog)) return false;
      const links = visible(card,"header a[href]").filter(a=>a.closest("article")===card).map(path);
      return links.includes(target) && links.includes("/u/"+uid);
    });
    if (articles.length!==1) return null;
    const [card] = articles;
    const bodies = visible(card,'[class*="_wbtext_"]').filter(el=>el.closest("article")===card &&
      !el.closest('blockquote,[class*="comment" i],[class*="repost" i]'));
    if (bodies.length!==1 || !bodies[0].innerText.trim()) return null;
    const text = bodies[0].innerText;
    if (previous && text!==previous) throw new Error("原帖内容已变化，请重新核对。");
    return {card,text};
  };
  try {
    const {card,text} = await wait(locate,"未能核对登录账号和原帖，请确认原帖仍可访问。");
    if (!previous) return {text};
    if (visible(document,dialog).length) throw new Error("已有弹窗，请在微博中核对。");
    const controls = visible(card,'.woo-pop-wrap[class*="_more_"] > .woo-pop-ctrl')
      .filter(el=>el.closest("article")===card);
    if (controls.length!==1) throw new Error("无法定位原帖菜单，请手动打开微博编辑。");
    const menu = controls[0].parentElement;
    controls[0].click();
    const edit = await wait(()=>{
      if (locate()?.card!==card) throw new Error("原帖页面已变化，已停止。");
      const entries = visible(menu,'[role="button"],button,.woo-pop-item-main')
        .filter(el=>/^编辑微博(?:\s|会员|今日|$)/.test(el.innerText.trim()));
      if (entries.length!==1) return null;
      if (entries[0].matches(':disabled,[aria-disabled="true"]') || /剩余\s*0\s*次/.test(entries[0].innerText))
        throw new Error("微博暂不允许编辑，请检查会员权限或剩余次数。");
      return entries[0];
    },"没有找到「编辑微博」，请检查微博会员权限及编辑次数。");
    edit.click();
    await wait(()=>visible(document,dialog).some(el=>el.innerText.includes("编辑微博") &&
      visible(el,"textarea").some(field=>field.value.trim() && !field.disabled && !field.readOnly)),
      "编辑窗口未就绪，请查看微博提示。助手没有提交修改。");
    return {opened:true};
  } catch (error) { return {error:error.message}; }
}

export async function openPostEditor(raw, job) {
  const match = /^https:\/\/(?:www\.)?weibo\.com(\/(\d+)\/[a-zA-Z0-9]+)\/?(?:[?#].*)?$/.exec(raw);
  if (!match) throw new Error("请粘贴微博原帖链接，例如 https://weibo.com/数字账号/帖子编号。");
  const [,path,uid] = match;
  if (job?.publisher && job.publisher!==uid) throw new Error("原帖作者与发布账号不一致。");
  const tab = await openWeiboPage("https://weibo.com"+path);
  const target = {tabId:tab.id};
  const run = async previous => {
    const [execution] = await chrome.scripting.executeScript({target,func:inspectOrOpen,args:[path,previous]});
    if (!execution?.result || execution.result.error)
      throw new Error(execution?.result?.error || "原帖页面无法读取。");
    return execution;
  };
  const {documentId,result} = await run(null);
  if (!documentId || !result.text) throw new Error("原帖尚未加载。");
  if (job && !matchesListing(result.text,job)) throw new Error("原帖编号或售价与任务不符，请人工核对。");
  target.documentIds = [documentId];
  await run(result.text);
  return "已打开微博原帖编辑窗口，请在微博确认修改。原始台账保持不变。";
}
