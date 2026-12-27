import { ReloadOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { weiboProductsApi, type WeiboProduct } from "@/shared/api/weiboProducts.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { isMoneyString } from "@/shared/lib/money";
import { useSession } from "@/shared/state/session";
import { DataTable } from "@/shared/ui/lists/DataTable";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { FilteredListEmpty } from "@/shared/ui/lists/FilteredListEmpty";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { MoneyText } from "@/shared/ui/MoneyText";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { SearchField } from "@/shared/ui/filters/SearchInput";
import { Select } from "@/shared/ui/Select";
import { StatusTag } from "@/shared/ui/StatusTag";
import "./SharedProducts.css";
import { ProductEditor } from "./ProductEditor";

const beijing = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const systems: Record<string, string> = { iq: "苹果 QQ", aq: "安卓 QQ", iv: "苹果微信", av: "安卓微信" };

function validTimestamp(ms?: number | null): ms is number {
  return typeof ms === "number" && ms > 0 && Number.isSafeInteger(ms) && Number.isFinite(new Date(ms).getTime());
}

function timestamp(ms?: number | null, includeSeconds = false) {
  if (!validTimestamp(ms)) return "—";
  const formatted = beijing.format(ms);
  return includeSeconds ? formatted : formatted.slice(0, 16);
}

// 货源方的上架时间已是北京时间，不按浏览器时区二次转换。
function listedTime(value?: string | null) {
  const parts = value?.trim().match(/^(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!parts) return "—";
  const [year, month, day, hour, minute, second] = parts.slice(1).map(part => Number(part || 0));
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day ||
      date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || date.getUTCSeconds() !== second) return "—";
  return date.toISOString().slice(0, 16).replace("T", " ");
}

function validPrice(value?: string | null) {
  return isMoneyString(value) && !value.startsWith("-") && /[1-9]/.test(value);
}

function productRow({ goods, capture, product, priceAlert }: WeiboProduct) {
  const system = product?.system;
  const code = product?.code;
  const camp = product?.camp || capture?.camp;
  const hasPriceChange = validPrice(capture?.cost) && validTimestamp(capture?.priceUpdatedAt);
  const search = [goods, code, camp, product?.peer, product?.peerCode, product?.crab, capture?.game].join(" ").toLowerCase();
  return {
    ...product, ...capture, goods, code, camp, search, priceAlert,
    shelfStatus: capture?.shelfStatus || "未确认",
    latestPrice: hasPriceChange ? capture?.cost : null,
    priceUpdatedAt: hasPriceChange ? capture?.priceUpdatedAt : null,
    original: product?.floorPrice && !product.floorPriceAuto ? product.floorPrice : capture?.original,
    system: system ? systems[system] || system : null,
  };
}

type ProductRow = ReturnType<typeof productRow>;

function PriceChanges({ alert }: { alert: NonNullable<WeiboProduct["priceAlert"]> }) {
  return <>
    {alert.changes.map(({ label, before, after, delta }) => <div key={label} className="weibo-products__change">
      <span>{label}</span> <span><MoneyText value={before} /> → <MoneyText value={after} /></span>
      {" "}<span>{delta.startsWith("-") ? "下跌 " : "上涨 +"}<MoneyText value={delta} tone="auto" strong /></span>
    </div>)}
    <small>{timestamp(alert.at)}</small>
  </>;
}

function amount(value?: string | null) {
  return validPrice(value) ? <MoneyText value={value} /> : "—";
}

export function SharedProducts() {
  const [editing,setEditing] = useState<WeiboProduct>();
  const { dataOwnerKey } = useSession();
  const session = useRequestSession(dataOwnerKey);
  const [items, setItems] = useState<WeiboProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<NormalizedError | null>(null);
  const [query, setQuery] = useState("");
  const [shelf, setShelf] = useState<string>();
  const [onlyChanges, setOnlyChanges] = useState(false);
  const { pending, run, isPending, clearError, error: readError } = useAsyncAction();
  const marking = useRef<string>();

  const refresh = useCallback(async () => {
    if (isPending()) return;
    const { token, signal } = session.startRead();
    setLoading(true);
    setError(null);
    clearError();
    try {
      const result = await weiboProductsApi.list(signal);
      if (session.isCurrent(token)) setItems(result.items);
    } catch (cause) {
      if (session.isCurrent(token)) setError(normalizeError(cause));
    } finally {
      if (session.isCurrent(token)) setLoading(false);
    }
  }, [session, isPending, clearError]);
  useEffect(() => { void refresh(); }, [refresh, dataOwnerKey]);

  function markRead(goods: string, alertId: string) {
    if (loading || isPending()) return;
    marking.current = goods;
    setError(null);
    const token = session.start();
    void run(async () => {
      const updated = await weiboProductsApi.read(goods, alertId);
      // 读取期间可能又有新价格。以服务器给当前账号返回的提醒为准。
      if (session.isCurrent(token)) setItems(previous => previous.map(row => row.goods === goods ? updated : row));
    });
  }

  const rows = useMemo(() => items.map(productRow), [items]);
  const statuses = [...new Set(rows.map(row => row.shelfStatus))];
  const keyword = query.trim().toLowerCase();
  const changed = rows.filter(row => row.priceAlert).length;
  const visible = rows.filter(row => (!onlyChanges || row.priceAlert)
    && (!shelf || row.shelfStatus === shelf) && (!keyword || row.search.includes(keyword)));
  function reset() {
    setQuery("");
    setShelf(undefined);
    setOnlyChanges(false);
  }

  const { arrange, view } = useListViewColumns("WEIBO_PRODUCTS");
  const columns: ColumnsType<ProductRow> = [
    { title: "我方编码", dataIndex: "code", className: "weibo-products__code", render: (code, row) => <>
      <strong>{code || "待编号"}</strong><small>ID {row.goods}</small>
    </> },
    { title: "货源状态", dataIndex: "shelfStatus", className: "weibo-products__shelf", render: (status, row) => <>
      <StatusTag status={status} color={row.syncIssue ? "warning" : status === "在售" ? "success" : "default"} />
      {!!row.syncedAt && <small>同步 {timestamp(row.syncedAt)}</small>}
      {row.syncIssue && <small className="weibo-products__issue">未核实 · {row.syncIssue}</small>}
    </> },
    { title: "价格变动", key: "priceAlert", render: (_, row) => row.priceAlert
      ? <PriceChanges alert={row.priceAlert} /> : "—" },
    { title: "最新价格", dataIndex: "latestPrice", align: "right", render: amount },
    { title: "价格更新时间", dataIndex: "priceUpdatedAt", render: value => timestamp(value, true) },
    { title: "折后提货价", dataIndex: "cost", align: "right", render: amount },
    { title: "原价", dataIndex: "original", align: "right", render: amount },
    { title: "展示价", dataIndex: "display", align: "right", render: amount },
    { title: "挂售价", dataIndex: "privatePrice", align: "right", render: amount },
    { title: "微博售价", dataIndex: "price", align: "right", render: amount },
    { title: "营地", dataIndex: "camp" },
    { title: "系统", dataIndex: "system" },
    { title: "同行原编码", dataIndex: "peerCode" },
    { title: "同行名称", dataIndex: "peer" },
    { title: "螃蟹编码", dataIndex: "crab" },
    { title: "发布平台", dataIndex: "platform" },
    { title: "游戏", dataIndex: "game", className: "weibo-products__game" },
    { title: "上架时间", dataIndex: "listedAt", render: listedTime },
    { title: "采集时间", dataIndex: "capturedAt", render: value => timestamp(value) },
    { title: "操作", key: "actions", render: (_, { goods, priceAlert }) => <>
      <PermissionButton permission="weibo.edit" size="small" disabled={pending || loading}
        onClick={() => setEditing(items.find(item => item.goods === goods))}>编辑</PermissionButton>
      {priceAlert && <PermissionButton permission="weibo.use" size="small" aria-label="标为已读" disabled={pending || loading}
        loading={pending && goods === marking.current}
        onClick={() => markRead(goods, priceAlert.id)}>标为已读</PermissionButton>}</> },
  ];
  return <ListPanelCard title="共享商品" className="desktop-center weibo-products ui-list-card--actions"
    titleExtra={<span role="status" className="weibo-products__summary">
      共 {rows.length} 件 · 价格变动 <strong>{changed}</strong> 件
    </span>}
    help="有微博铺货权限的账号共享商品。折后提货价变动后显示最新价格。价格变动仅在这里提醒，标为已读仅对当前账号生效。时间为北京时间，金额单位为元。"
    notices={<ErrorBanner error={error || readError} onRetry={error ? refresh : undefined} />}
    filters={<>
      <SearchField className="ui-filter-search" aria-label="搜索商品" placeholder="编码、营地、同行或游戏"
        value={query} onChange={event => setQuery(event.target.value)} />
      <Select aria-label="筛选货源状态" placeholder="全部货源" value={shelf} allowClear
        options={statuses.map(value => ({ value, label: value }))} onChange={setShelf} />
      <PermissionButton permission="weibo.use" aria-pressed={onlyChanges} type={onlyChanges ? "primary" : "default"}
        onClick={() => setOnlyChanges(active => !active)}>仅看变价</PermissionButton>
    </>}
    createAction={<PermissionButton permission="weibo.use" aria-label="刷新商品" icon={<ReloadOutlined aria-hidden />} loading={loading}
      disabled={pending} onClick={refresh}>刷新商品</PermissionButton>}>
    <DataTable columns={arrange(columns)} rows={visible} rowKey="goods" ariaLabel="共享商品" desktopDetail
      pageSize={view?.page_size ?? 10} resetKey={JSON.stringify([keyword, shelf, onlyChanges])}
      loading={loading} loadFailed={!!error} showHeaderWhileLoading
      emptyText={shelf || keyword || onlyChanges
        ? <FilteredListEmpty subject="商品" clearLabel="清空筛选" onClear={reset} />
        : "暂无共享商品。商品同步后可在此查看。"} />
    {editing && <ProductEditor key={editing.goods} item={editing} close={() => setEditing(undefined)} saved={updated => {
      setItems(previous => previous.map(row => row.goods === updated.goods ? updated : row));
      setEditing(undefined);
    }} />}
  </ListPanelCard>;
}
