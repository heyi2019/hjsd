// 入队、发送前复查和原帖核对使用同一套边界。V10 等游戏属性允许与 YYW 编号共存。
export function matchesListing(text, {code, price, goods}) {
  if (!/^[A-Z]{1,10}\d{1,12}$/.test(code)) return false;
  const body = text.replace(/[\u200b-\u200d\ufeff]/g,"");
  const prefix = code.replace(/\d+$/, "");
  const tokens = body.match(/[a-zA-Z0-9]+/g) || [];
  const codes = tokens.filter(token => token.toUpperCase().startsWith(prefix) && /\d/.test(token[prefix.length]));
  if (codes.length !== 1 || codes[0] !== code) return false;
  const prices = [...body.matchAll(/[¥￥]\s*(\d+(?:\.\d+)?)(?![\d.,])/g)];
  if (prices.length !== 1 || prices[0][1] !== price) return false;
  return ![...body.matchAll(/商品编号\s*[：:]?\s*(\d+)/g)].some(match=>match[1]!==goods);
}
