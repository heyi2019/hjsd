import { Form } from "antd";
import { useEffect, useRef, useState, type ElementRef } from "react";
import { Select } from "../../ui";
import { usePartyOptionSearch } from "./usePartyOptionSearch";

/** 关联方的搜索、新建草稿和返回搜索状态。具体字段及校验由各表单负责。 */
export function usePartyPicker<Row extends { id: number; display_name: string }>(
  kind: "customer" | "counterparty",
  load: (keyword: string) => Promise<Row[]>,
  label: (row: Row) => string,
  loadOnlyWhenOpen: boolean,
) {
  const form = Form.useFormInstance();
  const modeField = `${kind}_mode`;
  const inputField = `${kind}_input`;
  const creating = Form.useWatch(modeField, form) === "new";
  const [open, setOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [selected, setSelected] = useState<{ id: number; label: string } | null>(null);
  const picker = useRef<ElementRef<typeof Select>>(null);
  const resumeSearch = useRef(false);
  const restoringSearch = useRef(false);
  const savedDraft = useRef<Record<string, unknown> | null>(null);
  const options = usePartyOptionSearch(load, !creating && (!loadOnlyWhenOpen || open));

  useEffect(() => {
    if (!creating && resumeSearch.current) {
      resumeSearch.current = false;
      picker.current?.focus();
      const frame = requestAnimationFrame(() => { restoringSearch.current = false; });
      return () => { cancelAnimationFrame(frame); restoringSearch.current = false; };
    }
  }, [creating]);

  function search(value: string, explicit = false) {
    if (!explicit && restoringSearch.current && !value) return;
    setSearchText(value);
    options.search(value);
  }

  function select(id: unknown) {
    const row = options.rows.find((item) => item.id === id);
    setSelected(row ? { id: row.id, label: label(row) } : null);
    form.setFieldValue(`${kind}_selected_name`, row?.display_name);
    savedDraft.current = null;
    search("", true);
  }

  function editName(name: string) {
    savedDraft.current = { ...form.getFieldValue(inputField), display_name: name };
    resumeSearch.current = true;
    restoringSearch.current = true;
    search(name, true);
    setOpen(true);
    form.setFieldValue(modeField, "existing");
  }

  function create() {
    form.setFieldValue(`${kind}_id`, undefined);
    form.setFieldValue(`${kind}_selected_name`, undefined);
    form.setFieldValue(inputField, { ...savedDraft.current, display_name: searchText.trim() });
    form.setFieldValue(modeField, "new");
    savedDraft.current = null;
    setOpen(false);
    search("", true);
  }

  return { form, creating, open, setOpen, searchText, selected, picker, options, search, select, editName, create };
}
