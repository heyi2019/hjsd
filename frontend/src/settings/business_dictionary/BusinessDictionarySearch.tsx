import { Flex } from "antd";
import { useState } from "react";
import { SearchField } from "@/shared/ui/filters/SearchInput";
import { BUSINESS_DICTIONARY_ENTRIES as entries, type BusinessDictionaryEntry } from "./businessDictionaryData";
import { groupOf, type Texts } from "./businessDictionaryDraft";

function Highlight({ text, word }: { text: string; word: string }) {
  const parts = text.split(new RegExp("(" + word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "gi"));
  return <>{parts.map((part, index) => index % 2 ? <mark key={index}>{part}</mark> : part)}</>;
}

export function BusinessDictionarySearch({ text, editor, locate }: {
  text: Texts; editor?: boolean; locate: (entry: BusinessDictionaryEntry) => void;
}) {
  const [query, setQuery] = useState("");
  const word = query.trim().toLowerCase();
  const hits = word ? entries.filter(entry => [groupOf(entry), entry.label, text[entry.id]]
    .some(value => value.toLowerCase().includes(word))) : [];
  const label = editor ? "定位编辑条目" : "搜索业务字典";
  return <div className="dictionary-search">
    <Flex align="center" gap="small" wrap>
      <SearchField type="search" aria-label={label} placeholder={editor ? "搜索并定位要修改的说明" : "搜索分类、条目或说明"}
        value={query} maxLength={100} onChange={event => setQuery(event.target.value)}
        onPressEnter={event => {
          event.preventDefault();
          if (!event.nativeEvent.isComposing && hits.length) { setQuery(""); locate(hits[0]); }
        }} />
      <small role="status">{!word ? "共 " + entries.length + " 条" : hits.length ? "匹配 " + hits.length + " 条" : "没有匹配的说明，请换个关键词"}</small>
    </Flex>
    {word && <div className="dictionary-hits">
      {hits.map(entry => <button type="button" key={entry.id} onClick={() => { setQuery(""); locate(entry); }}>
        <strong><Highlight text={(groupOf(entry) === "基础信息" ? "基础信息 · " : "") + entry.label} word={word} /></strong>
        <span><Highlight text={text[entry.id]} word={word} /></span>
      </button>)}
    </div>}
  </div>;
}
