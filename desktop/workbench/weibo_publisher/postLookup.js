import { matchesListing } from "./listingIdentity.js";

// 同一解析器用于微博标签页和独立读取的匿名静态页面。注入标签页时不能依赖外部变量。
function scanTopic(target, guestRoot, author) {
  const page = guestRoot || document;
  const visible = el => guestRoot
    ? !el.closest('[hidden],[aria-hidden=true],noscript,script,style,[style*="display:none" i],[style*="display: none" i]')
    : el.getClientRects().length && getComputedStyle(el).visibility === "visible";
  const select = (root,selector) => [...root.querySelectorAll(selector)].filter(visible);
  const localPath = url => /^https:\/\/(www\.)?weibo\.com\//.test(url) ? new URL(url).pathname : "";
  if (!guestRoot && localPath(location.href).replace(/\/$/,"") !== target) return null;
  const cardSelector = 'article,[role="article"],[class*="Feed_wrap_"]';
  const pathOf = link => {
    try { return localPath(guestRoot ? new URL(link.getAttribute("href"),"https://weibo.com").href : link.href); }
    catch { return ""; }
  };
  const user = link => pathOf(link).match(/^\/u\/(\d+)\/?$/)?.[1];
  const navigation = select(page,'nav a[href],header a[href],[role="navigation"] a[href],[class*="Nav_"] a[href],[class*="woo-top-nav"] a[href]')
    .filter(link => !link.closest(cardSelector+',dialog,[role="dialog"],aside'));
  const accounts = new Set(guestRoot ? [author] : navigation.map(user).filter(Boolean));
  // 有的超话页用普通容器呈现顶部导航。只在同时有首页和消息的最小区块取账号。
  if (!accounts.size) {
    for (const inbox of select(document,'a[href$="/at/weibo"]')) {
      if (inbox.closest(cardSelector+',dialog,[role="dialog"],aside')) continue;
      for (let bar=inbox.parentElement; bar && bar!==document.body; bar=bar.parentElement) {
        if (bar.querySelector(cardSelector)) break;
        const menu = select(bar,"a[href]");
        if (!menu.some(link=>localPath(link.href)==="/")) continue;
        menu.map(user).filter(Boolean).forEach(id=>accounts.add(id));
        break;
      }
    }
  }
  if (accounts.size !== 1) return null;
  const [uid] = accounts;
  const posts = [];
  let read = 0;
  const excluded = 'dialog,[role="dialog"],[contenteditable],blockquote,[class*="comment" i],[class*="retweet" i],[class*="repost" i]';
  for (const card of select(page,cardSelector)) {
    if (card.closest(excluded)) continue;
    const heads = select(card,'header a[href],[class*="head" i] a[href],a[title][href]')
      .filter(a=>a.closest(cardSelector)===card && !a.closest(excluded));
    const urls = new Set(heads.map(pathOf).filter(path=>/^\/\d+\/[a-zA-Z0-9]+$/.test(path)));
    const [path] = urls;
    if (urls.size!==1) continue;
    const authors = heads.map(user).filter(Boolean);
    if (authors.some(id=>!path.startsWith("/"+id+"/"))) continue;
    const bodies = select(card,'[class*="_wbtext_"],[class*="Feed_body_"],.wbpro-feed-content')
      .filter(el=>el.closest(cardSelector)===card && !el.closest(excluded) && !el.querySelector(excluded));
    // 优先取正文最内层，避免拼入引用、评论或其他帖子的编号和售价。
    const texts = bodies.filter(el=>!bodies.some(other=>el!==other && el.contains(other)));
    if (texts.length!==1) continue;
    read++;
    if (!path.startsWith("/"+uid+"/")) continue;
    if (guestRoot && (!authors.includes(uid) || texts[0].querySelector("script,style,[hidden],[aria-hidden=true]"))) continue;
    posts.push({url:"https://weibo.com"+path, text:guestRoot ? texts[0].textContent : texts[0].innerText});
  }
  return {uid, read, posts};
}

function matchingLinks(scan, job) {
  return [...new Set(scan.posts.filter(p=>matchesListing(p.text,job)).map(p=>p.url))];
}

export async function readTopic(job, target) {
  try {
    const [execution] = await chrome.scripting.executeScript({
      target, func:scanTopic, args:[new URL(job.url).pathname],
    });
    const scan = execution?.result;
    if (scan) return {uid:scan.uid, read:scan.read, links:matchingLinks(scan,job)};
  } catch { /* 关闭、刷新或跳转均不能作为未发出的证据。 */ }
  return null;
}

// 新开的超话页可能先出现导航再出现帖子。定时发布必须等到有可核对的信息流。
export async function waitForTopic(job, target, uid, stopped) {
  let current;
  for (let i=0;i<12;i++) {
    if (stopped?.()) throw new Error("已暂停，未点击发布。");
    current = await readTopic(job,target);
    if (uid && current && current.uid!==uid) throw new Error("微博账号已变化，已暂停。");
    if (current?.read) return current;
    await new Promise(done=>setTimeout(done,250));
  }
  throw new Error(current ? "超话信息流尚未加载，无法核对旧帖，已停止。" : "无法确认微博账号，请检查登录和目标超话。");
}

async function guestMatch(job, uid, url) {
  if (!/^https:\/\/weibo\.com\/p\/100808[a-f0-9]{32}$/.test(job.url)) return false;
  try {
    const response = await fetch(job.url, {
      credentials:"omit", redirect:"error", cache:"no-store", referrerPolicy:"no-referrer",
      signal:AbortSignal.timeout(4500),
    });
    if (!response.ok || response.url!==job.url || !response.headers.get("content-type")?.includes("text/html")) return false;
    // 只解析静态标签，不挂载到页面，不运行网页脚本或加载外部资源。
    const template = document.createElement("template");
    template.innerHTML = await response.text();
    const links = matchingLinks(scanTopic(null,template.content,uid), job);
    return links.length===1 && links[0]===url;
  } catch { return false; }
}

async function assess(job, results) {
  const uid = results[0]?.uid;
  if (new Set(results.map(r=>r.uid)).size!==1 || (job.publisher && uid!==job.publisher))
    return {message:"无法确定唯一的微博登录账号，请核对账号并等待超话加载。"};
  const links = new Set(results.flatMap(r=>r.links));
  if (!results.some(r=>r.read)) return {message:"未识别到帖子。请等待超话列表加载，若页面改版请手动核对。"};
  if (!links.size) return {message:"已加载的超话内容中未找到匹配原帖。请查看「最新」和审核提示，勿据此重发。"};
  if (links.size>1) return {message:"找到多条匹配原帖，请在超话中逐条核对，勿重复发布。"};
  const [url] = links;
  if (job.previousLinks?.includes(url)) return {message:"发送前已有匹配，无法确认本次新帖，请人工核对。"};
  if (job.status!=="sent") return {url, message:"登录账号、超话、编号和售价匹配。请打开原帖核对作者、时间和图文。"};
  const visible = await guestMatch(job, uid, url);
  return {url, message:visible ? "核对时超话原帖未登录可见。" : "本人已匹配，公开展示待核实。"};
}

export async function findPost(job) {
  const path = new URL(job.url).pathname;
  if (!/^\/p\/100808[a-f0-9]{32}$/.test(path)) throw new Error("请核对目标超话地址。");
  const tabs = await chrome.tabs.query({url:["https://weibo.com"+path+"*","https://www.weibo.com"+path+"*"]});
  if (!tabs.length) return {message:"请先打开上方超话链接，切到「最新」，再回这里查找。"};
  const scans = await Promise.all(tabs.map(tab=>readTopic(job,{tabId:tab.id})));
  return assess(job, scans.filter(Boolean));
}

export async function verifyPublication(job, target, stopped) {
  if (!job.publisher) return {message:"发送时未识别到账号，公开展示待核实。请在超话「最新」中查找原帖。"};
  let scan;
  for (const delay of [0,500,1000,1500]) {
    if (delay) await new Promise(done=>setTimeout(done,delay));
    if (stopped()) return {message:"已暂停核对，公开展示待核实。"};
    scan = await readTopic(job,target);
    if (!scan || scan.uid!==job.publisher || scan.links.length) break;
  }
  return assess(job,scan ? [scan] : []);
}
