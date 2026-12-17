import { useRef, useState } from "react";
import { Space, Typography } from "antd";
import { downloadBlob } from "@/shared/api/download";
import { importLibrary, type Library } from "@/shared/api/libraryImport.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { ErrorBanner, PermissionButton } from "@/shared/ui";

type Props = {
  target: Library;
  title: string;
  example: object;
  disabled: boolean;
  read?: () => Promise<unknown[]>;
  reload: () => void;
  onPending?: (value: boolean) => void;
};

export function LibraryTransfer({ target, title, example, disabled, read, reload, onPending }: Props) {
  const permission = target !== "phrases" && "game" in target ? "order-type.manage" : "option-set.manage";
  const picker = useRef<HTMLInputElement>(null);
  const action = useAsyncAction();
  const session = useRequestSession(JSON.stringify(target));
  const [draft, setDraft] = useState<{ name: string; items: unknown[] }>();
  const [notice, setNotice] = useState("");
  const locked = disabled || action.pending;

  function download(rows: unknown[], name: string) {
    const text = rows.map(row => JSON.stringify(row)).join("\n") + "\n";
    downloadBlob(new Blob([text], { type: "application/x-ndjson;charset=utf-8" }), name + ".jsonl");
  }

  function run(mode: "read" | "write" | "export", file?: File) {
    void action.run(async () => {
      const token = session.start();
      setNotice("");
      onPending?.(true);
      try {
        if (mode === "export" && read) {
          const rows = await read();
          if (!session.isCurrent(token)) return;
          if (!rows.length) { setNotice("暂无可导出的记录"); return; }
          download(rows, title);
          setNotice("已导出 " + rows.length + " 条");
        } else if (file) {
          const text = await file.text();
          if (!session.isCurrent(token)) return;
          const items: unknown[] = [];
          let start = text.startsWith("\uFEFF") ? 1 : 0;
          for (let lineNo = 1; start < text.length; lineNo++) {
            if (lineNo % 1000 === 0) {
              await new Promise<void>(resolve => window.setTimeout(resolve, 0));
              if (!session.isCurrent(token)) return;
            }
            const end = text.indexOf("\n", start);
            const line = text.slice(start, end < 0 ? text.length : end);
            start = end < 0 ? text.length : end + 1;
            if (!line.trim()) continue;
            try {
              const row = JSON.parse(line);
              if (row && typeof row === "object" && !Array.isArray(row)) {
                items.push(row);
                continue;
              }
            } catch { /* 统一提示文件行号 */ }
            throw new Error("第 " + lineNo + " 行格式错误，每行应为一个 JSON 对象");
          }
          if (!items.length) throw new Error("文件中没有记录");
          setDraft({ name: file.name, items });
        } else if (mode === "write" && draft) {
          const result = await importLibrary(target, draft.items);
          if (!session.isCurrent(token)) return;
          setNotice("新增 " + result.created + " 条，跳过 " + result.skipped + " 条");
          setDraft(undefined);
          reload();
        }
      } finally {
        if (session.isCurrent(token)) onPending?.(false);
      }
    });
  }

  return <div className="ui-stack">
    <Space wrap>
      <input hidden ref={picker} type="file" accept=".jsonl,.ndjson" aria-label={title + "文件"} onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) run("read", file);
      }} />
      {draft ? <>
        <span>{draft.name} · {draft.items.length} 条，导入到{title}。仅新增，重复跳过，启用项立即生效。请先移除敏感信息。</span>
        <PermissionButton aria-label="确认导入" permission={permission} loading={action.pending} disabled={locked} onClick={() => run("write")}>确认导入</PermissionButton>
        <PermissionButton aria-label="取消导入" permission={permission} disabled={action.pending} onClick={() => { setDraft(undefined); action.clearError(); }}>取消导入</PermissionButton>
      </> : <>
        <PermissionButton permission={permission} disabled={locked} loading={action.pending}
          onClick={() => picker.current?.click()}>导入{title}</PermissionButton>
        {read && <PermissionButton permission={permission} disabled={locked} loading={action.pending}
          onClick={() => run("export")}>导出{title}</PermissionButton>}
        <PermissionButton permission={permission} disabled={locked} onClick={() => void action.run(async () => {
          download([example], title + "导入示例");
        })}>下载{title}示例</PermissionButton>
        <Typography.Text type="secondary">JSONL · {target === "phrases" ? "使用下方分组导出的文件" :
          "game" in target ? "全部分类，不含参考图和展示优先级配置" : "全部样本，含撤回记录，请妥善保管"}</Typography.Text>
      </>}
      {notice && <span role="status">{notice}</span>}
    </Space>
    <ErrorBanner error={action.error} />
  </div>;
}
