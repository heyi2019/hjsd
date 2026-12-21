import { useState } from "react";
import type { DemoOrder } from "../../shared/api/guest.api";

const tabs = ["工作台", "订单", "库存", "客户", "资金"];
const money = (value: number) => "¥" + value.toLocaleString("zh-CN");
const sum = (rows: DemoOrder[], field: 3 | 4) => rows.reduce((n, row) => n + row[field], 0);

export function GuestShowcase({ orders }: { orders: DemoOrder[] }) {
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState("");
  const sold = orders.filter(row => row[4] > 0);
  const stock = orders.filter(row => !row[4]);
  const customers = [...new Set(orders.map(row => row[2]))];
  const rows = (page === 2 ? stock : orders).filter(row => row.slice(0, 3).join(" ").toUpperCase().includes(filter.trim().toUpperCase()));
  const sales = sum(sold, 4);
  const cost = sum(sold, 3);
  const held = sum(stock, 3);
  function go(index: number, customer = "") {
    setPage(index);
    setFilter(customer);
    setExpanded("");
    window.scrollTo(0, 0);
  }
  const facts = [
    ["成交回款", money(sales), 4], ["在库占用", money(held), 2],
    ["累计订单", orders.length + " 笔", 1], ["往来客户", customers.length + " 位", 3],
  ] as const;
  return <main className="guest-demo">
    <nav aria-label="演示导航">{tabs.map((tab, index) => <button key={tab} onClick={() => go(index)}
      aria-current={page === index ? "page" : undefined}>{tab}</button>)}</nav>
    <div className="guest-row"><h2>{page ? tabs[page] + (page === 4 ? "概览" : "台账") : "星海工作室"}</h2><small>模拟数据 · 只读</small></div>
    {page === 0 && <>
      <section className="guest-hero">
        <div>已售订单利润</div><strong>{money(sales - cost)}</strong>
        <div>成交 {sold.length} 笔　·　在库 {stock.length} 个</div>
        <svg viewBox="0 0 280 120" aria-label="按订单顺序累计利润走势" role="img">
          <defs><linearGradient id="fill" x2="0" y2="1"><stop stopColor="#80f5ed" stopOpacity=".6"/><stop offset="1" stopColor="#80f5ed" stopOpacity="0"/></linearGradient></defs>
          <polyline fill="url(#fill)" stroke="#99fff2" strokeWidth="3" points={"0,120 " + [...orders].reverse().map((_, i) => {
            const group = orders.slice(-1 - i).filter(row => row[4]);
            return ((i + 1) * 35) + "," + (116 - 100 * (sum(group, 4) - sum(group, 3)) / (sales - cost));
          }).join(" ") + " 282,122"} />
        </svg>
      </section>
      <div className="guest-facts">{facts.map(([label, value, target]) =>
        <button key={label} onClick={() => go(target)}><small>{label} ↗</small><b>{value}</b></button>)}</div>
    </>}
    {page === 4 && <section className="guest-list">
      <h3>资金流向</h3>
      {[["售出回款", sales], ["购入支出", sum(orders, 3)], ["其中在库占用", held], ["收支净额", sales - cost - held]].map(([label, value]) =>
        <div className="guest-row" key={label}><span>{label}</span><b>{money(Number(value))}</b></div>)}
      <p>已售订单利润 {money(sales - cost)}，另有 {money(held)} 用于未售库存。</p>
    </section>}
    {page === 3 ? <section className="guest-list">
      <p>选择客户，查看关联订单。</p>
      {customers.map(name => <button className="guest-line" key={name} onClick={() => go(1, name)}>
        <b>{name}</b><span>{orders.filter(row => row[2] === name).length} 笔订单　›</span>
      </button>)}
    </section> : <section className="guest-list">
      <div className="guest-row"><h3>{["最近订单", "全部订单", "在库账号", "", "订单收支"][page]}</h3>
        {!page && <button onClick={() => go(1)}>查看全部 ›</button>}</div>
      {page > 0 && <input type="search" aria-label="搜索台账" placeholder="搜索订单号、游戏或客户" value={filter}
        onChange={event => { setFilter(event.target.value); setExpanded(""); }} />}
      {!rows.length && <p>没有匹配的记录</p>}
      {rows.slice(0, page ? rows.length : 3).map(([id, game, name, buy, sell, status]) =>
        <article key={id}>
          <button className="guest-line" aria-expanded={expanded === id} onClick={() => setExpanded(expanded === id ? "" : id)}>
            <span><b>{game}</b><small>{id} · {name}</small></span>
            <span><b>{money(sell || buy)}</b><small>{status} {expanded === id ? "⌃" : "⌄"}</small></span>
          </button>
          {expanded === id && <div className="guest-detail">
            <div>购入支出　{money(buy)}</div>
            {sell ? <><div>售出回款　{money(sell)}</div><b>订单利润　{money(sell - buy)}</b></> : <div>尚未售出，成本计入库存占用。</div>}
            <button onClick={() => go(1, name)}>查看{name}的全部订单 →</button>
          </div>}
        </article>)}
    </section>}
    <div className="guest-row"><small>演示 {page + 1} / 5</small>
      <button className="guest-primary" onClick={() => go((page + 1) % tabs.length)}>{page === 4 ? "回到工作台" : "下一页 · " + tabs[page + 1]} →</button></div>
  </main>;
}
