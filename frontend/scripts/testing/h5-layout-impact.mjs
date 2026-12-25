/** 只认可个人名片的布局调整及指定页面内的 CSS。输入为同一路径的两版源码。 */
import { readFileSync } from "node:fs";
import postcss from "postcss";
import ts from "typescript";

function profile(text) {
  const file = ts.createSourceFile("MyPage.tsx", text, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length) throw new Error("无法解析我的页面");
  const cards = [];
  function visit(node) {
    if (ts.isJsxElement(node) && node.openingElement.getText(file).includes('className="h5-profile__identity"')) cards.push(node);
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (cards.length !== 1) throw new Error("无法定位唯一名片");
  const card = cards[0];
  const parts = [text.slice(0, card.openingElement.end)];
  function content(node) {
    if (ts.isJsxText(node) && !node.text.trim()) return;
    // 仅展开没有事件、表达式和其他属性的布局容器，控件、条件、参数及顺序必须相同。
    if (ts.isJsxElement(node) && /^<div className="h5-profile__[\w-]+">$/.test(node.openingElement.getText(file))) {
      node.children.forEach(content);
    } else parts.push(node.getText(file));
  }
  card.children.forEach(content);
  // 旧版切换器紧跟名片。只接受原样控件在此处与名片内之间移动。
  const siblings = card.parent.children;
  const next = siblings.slice(siblings.indexOf(card) + 1).find(n => !ts.isJsxText(n) || n.text.trim());
  const adjacent = next && ts.isJsxSelfClosingElement(next) && next.getText(file) === "<TeamSwitcher mobile />";
  if (adjacent) content(next);
  parts.push(text.slice(adjacent ? next.end : card.end));
  return parts;
}

function globalStyles(path, text) {
  const allowed = path === "MyPage.css"
    ? /^\.h5-profile__[\w-]+$/
    : /^(?:\.game-catalog__body|\.h5-settings \.list-columns-panel|:root\[data-h5-period\] \.game-catalog__body \.h5-record__actions \.ant-space)$/;
  return postcss.parse(text).nodes.filter(node => {
    if (node.type !== "rule" || !node.selectors.every(s => allowed.test(s))) return true;
    let unsafe = false;
    node.walkAtRules(() => { unsafe = true; });
    node.walkRules(rule => {
      if (!rule.selectors.every(s => /^&(?:[ .:>]|$)/.test(s))) unsafe = true;
    });
    return unsafe;
  }).map(node => node.toString());
}

const entries = JSON.parse(readFileSync(0, "utf8"));
const verified = [];
for (const [path, [before, after]] of Object.entries(entries)) {
  const normalize = path.endsWith(".tsx") ? profile : text => globalStyles(path.split("/").at(-1), text);
  if (JSON.stringify(normalize(before)) === JSON.stringify(normalize(after))) verified.push(path);
}
process.stdout.write(JSON.stringify(verified));
