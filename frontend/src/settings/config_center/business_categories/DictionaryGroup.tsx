import { Tabs } from "antd";
import { useRef, useState, type ComponentProps } from "react";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { OptionDictionarySection } from "@/settings/shared/OptionDictionarySection";
import { useConfigDraft } from "../useConfigDraft";

type Dictionary = ComponentProps<typeof OptionDictionarySection> & { tab?: string };

export function DictionaryGroup({ items, stacked = false }: { items: Dictionary[]; stacked?: boolean }) {
  const [selected, setSelected] = useState("");
  const active = items.find(item => item.code === selected) ?? items[0];
  const draft = useConfigDraft("字典选项");
  const modified = useRef(new Set<string>());
  const section = ({ tab, ...item }: Dictionary) => (
    <OptionDictionarySection key={item.code} {...item} titleInTab={!stacked}
      onDraftChange={dirty => {
        if (dirty) modified.current.add(item.code);
        else modified.current.delete(item.code);
        draft.setDirty(modified.current.size > 0);
      }} />
  );
  return <>
    <ConfirmDialog {...draft.confirm} title="放弃未保存的选项？" danger
      description="离开后，尚未保存的选项修改将丢失。" okText="放弃修改" cancelText="继续编辑" />
    {stacked ? <div className="ui-stack intermediary-dictionaries">{items.map(section)}</div> :
      <Tabs className="dictionary-tabs" destroyOnHidden activeKey={active?.code}
        onChange={key => draft.proceed(() => { modified.current.clear(); setSelected(key); })}
        items={items.map(item => ({ key: item.code, label: item.tab ?? item.title, children: section(item) }))} />}
  </>;
}
