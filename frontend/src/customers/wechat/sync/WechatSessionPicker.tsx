import { Checkbox, Input } from "antd";
import dayjs from "dayjs";
import { memo, useMemo, useState } from "react";
import type { CollectorSession } from "@/shared/api/wechatCollector.api";

const filters = { all: "全部", private: "私聊", group: "群聊", recent: "有新消息", first: "未同步" } as const;

function chatTime(item: CollectorSession) {
  const value = item.last_timestamp;
  if (!value || value < 0) return 0;
  return value < 1e12 ? value * 1000 : value;
}

function hasNewMessages(item: CollectorSession) {
  return Boolean(item.synced_until && chatTime(item) > Date.parse(item.synced_until));
}

function timeLabel(value: number, today: string) {
  const time = dayjs(value);
  if (!value || !time.isValid()) return "—";
  return time.format(time.isSame(today, "day") ? "HH:mm" : time.isSame(today, "year") ? "MM-DD HH:mm" : "YYYY-MM-DD HH:mm");
}

function matchesFilter(item: CollectorSession, filter: keyof typeof filters) {
  if (filter === "recent") return hasNewMessages(item);
  if (filter === "first") return item.synced_until === null;
  return filter === "all" || item.is_group === (filter === "group");
}

// 选择其他会话时复用名称和时间，跨日后重新计算日期显示。
const SessionIdentity = memo(function SessionIdentity({ item, today }: { item: CollectorSession; today: string }) {
  const name = item.display_name || item.username;
  return (
    <span className="wc-identity">
      <span className={item.is_group ? "wc-group" : "wc-person"} aria-hidden>{Array.from(name).slice(0, item.is_group ? 2 : 1).join("")}</span>
      <span className="wc-name"><strong>{name}</strong><small>{item.is_group ? "群聊" : "私信"}{item.contact_only && " · 无当前会话"}</small></span>
      {item.last_timestamp !== undefined && <span className="wc-times">
        <span>{hasNewMessages(item) && <em>有新消息</em>}最后聊天 {timeLabel(chatTime(item), today)}</span>
        <small>{item.synced_until === null ? "本机未同步" : item.synced_until
          ? `已同步至 ${timeLabel(Date.parse(item.synced_until), today)}` : "同步时间未知"}</small>
      </span>}
    </span>
  );
});

type Props = {
  sessions: CollectorSession[];
  selected: string[];
  locked: boolean;
  onChange: (ids: string[]) => void;
};

export function WechatSessionPicker({ sessions, selected, locked, onChange }: Props) {
  const [review, setReview] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [filter, setFilter] = useState<keyof typeof filters>("all");
  const today = dayjs().format("YYYY-MM-DD");
  const { hasHistory, loadedIds, searchText } = useMemo(() => ({
    hasHistory: sessions.some(item => item.synced_until !== undefined),
    loadedIds: new Set(sessions.map(item => item.username)),
    searchText: sessions.map(item => `${item.display_name} ${item.username} ${item.labels.join(" ")}`.toLowerCase()),
  }), [sessions]);
  const selectedIds = useMemo(() => new Set(selected), [selected]);
  const missing = review ? selected.filter(id => !loadedIds.has(id)) : [];
  const query = keyword.trim().toLowerCase();
  const reviewIds = review ? selectedIds : null;
  const { visible, visibleIds } = useMemo(() => {
    const visible = sessions.filter((item, index) => reviewIds
      ? reviewIds.has(item.username)
      : matchesFilter(item, filter) && searchText[index].includes(query));
    return { visible, visibleIds: new Set(visible.map(item => item.username)) };
  }, [sessions, reviewIds, filter, searchText, query]);
  const checkedCount = selected.filter(id => visibleIds.has(id)).length;
  const exceedsLimit = selected.length + visibleIds.size - checkedCount > 1000;
  const deselect = (id: string) => onChange(selected.filter((value) => value !== id));

  return <div className="wc-picker">
    <div className="wc-tabs" role="group" aria-label="会话类型">
      {(Object.keys(filters) as Array<keyof typeof filters>).filter((key) => hasHistory || (key !== "recent" && key !== "first")).map((key) =>
        <button key={key} type="button" aria-pressed={!review && filter === key}
          onClick={() => { setFilter(key); setReview(false); }}>{filters[key]}</button>)}
      <button type="button" aria-pressed={review} onClick={() => setReview(true)}>已选 {selected.length}</button>
      {!review && <Input aria-label="筛选本机会话" allowClear value={keyword}
        onChange={(event) => setKeyword(event.target.value)} placeholder="搜索名称、微信号或标签" />}
    </div>
    <div className="wc-tools">
      {!review && <Checkbox disabled={locked || !visible.length || exceedsLimit}
        checked={!!visible.length && checkedCount === visibleIds.size}
        indeterminate={checkedCount > 0 && checkedCount < visibleIds.size}
        onChange={(event) => onChange(event.target.checked
          ? [...new Set([...selected, ...visibleIds])] : selected.filter((id) => !visibleIds.has(id)))}>
        全选当前结果
      </Checkbox>}
      {!review && checkedCount > 0 && checkedCount < visibleIds.size &&
        <button type="button" disabled={locked} onClick={() => onChange(selected.filter((id) => !visibleIds.has(id)))}>取消当前筛选结果</button>}
      <span>共 {review ? selected.length : visible.length} 个会话</span>
      <button type="button" disabled={locked || !selected.length} onClick={() => { onChange([]); setReview(false); }}>清空已选</button>
    </div>
    <div className="wechat-collector-sessions" key={review ? "review" : filter + query}>
      {!review && !visible.length && <p>没有匹配的会话，请调整关键词或会话类型</p>}
      {review && !selected.length && <p>暂无已选会话</p>}
      {review && missing.map((id) => <Checkbox key={id} checked disabled={locked}
        onChange={() => deselect(id)}>{id} · 本次未读取</Checkbox>)}
      {visible.map((item) => {
        const checked = selectedIds.has(item.username);
        return <Checkbox key={item.username} disabled={locked || (selected.length >= 1000 && !checked)}
          checked={checked} onChange={() => checked ? deselect(item.username) : onChange([...selected, item.username])}>
          <SessionIdentity item={item} today={today} />
        </Checkbox>;
      })}
    </div>
    <div className="wc-tools">
      <span>已选 {selected.length} / 1000 个会话</span>
      {!review && exceedsLimit && <span>全选将超过 1000 个，请缩小筛选范围</span>}
      {!review && selected.length > checkedCount && <strong>另有 {selected.length - checkedCount} 个已选会话也会同步</strong>}
      <button type="button" onClick={() => setReview(!review)}>{review ? "返回筛选结果" : "查看全部已选"}</button>
    </div>
  </div>;
}
