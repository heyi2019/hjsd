import { mapEvidence } from "@/shared/forms/evidence/evidenceBatch";
import { CheckOutlined } from "@ant-design/icons";
import { ConfigProvider, Form } from "antd";
import { useLayoutEffect, useRef, useState } from "react";
import { attachmentsApi } from "@/shared/api/attachments.api";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { isEvidenceVideo } from "@/shared/forms/evidence/accountEvidence";

import { compareMoney, sumMoney } from "@/shared/lib/money";

type Picture = { index: number; candidates: string[]; choice?: string };
const EMPTY: string[] = [];

/** OCR 按图片内容复用，金额按上传位置逐张核算。 */
export function ProofAmountSuggestions({ images = EMPTY, amountField, reading }: {
  images?: string[]; amountField: string; reading: boolean;
}) {
  const form = Form.useFormInstance();
  const current = Form.useWatch(amountField, form);
  const { componentDisabled } = ConfigProvider.useConfig();
  const session = useRequestSession(form);
  const [rows, setRows] = useState<Picture[]>();
  const cache = useRef(new Map<string, string[]>());
  const automatic = useRef<string | null>(null);
  const [filled, setFilled] = useState(false);

  useLayoutEffect(() => {
    const pictures = images.map((image, index) => ({ image, index }))
      .filter(({ image }) => image && !isEvidenceVideo(image));
    const active = new Set(pictures.map(({ image }) => image));
    for (const image of cache.current.keys()) {
      if (!active.has(image)) cache.current.delete(image);
    }
    setRows(undefined);
    setFilled(false);
    if (reading) return;
    if (!pictures.length) {
      setRows([]);
      return;
    }
    const { token, signal } = session.startRead();
    const recognize = async () => {
      // 同一图片只请求一次，重复上传的位置仍分别参与金额合计。
      const missing = [...active].filter(image => !cache.current.has(image));
      await mapEvidence(missing, signal, async image => {
        try {
          const { amounts } = await attachmentsApi.recognizeAmount(image, signal);
          if (session.isCurrent(token)) cache.current.set(image, amounts);
        } catch {
          // 单张失败不影响其他图片，失败项不写入缓存。
        }
      });
      if (!session.isCurrent(token)) return;
      setRows(pictures.map(({ image, index }) => {
        const candidates = cache.current.get(image) ?? [];
        return { index, candidates, choice: candidates.length === 1 ? candidates[0] : undefined };
      }));
    };
    void recognize();
    return session.invalidate;
  }, [images, reading, session]);

  const total = rows?.length && rows.every(row => row.choice) ? sumMoney(rows.map(row => row.choice)) : null;
  useLayoutEffect(() => {
    const value = String(form.getFieldValue(amountField) ?? "").trim();
    const previous = automatic.current;
    const owned = previous !== null && value === previous;
    if (!owned && (value || form.isFieldTouched(amountField))) {
      automatic.current = null;
      return;
    }
    if (owned || total !== null) {
      automatic.current = total;
      form.setFields([{ name: amountField, value: total ?? "", touched: false, errors: [] }]);
      setFilled(total !== null);
    }
  }, [amountField, form, total]);

  if (reading || !images.length || rows?.length === 0) return null;
  if (!rows) return <div className="fund-proof-result" role="status">正在识别凭证金额，可手动填写</div>;
  const missed = rows.filter(row => !row.candidates.length).length;
  const apply = (value: string, sum: boolean) => {
    automatic.current = sum ? value : null;
    setFilled(false);
    form.setFields([{ name: amountField, value, touched: !sum, errors: [] }]);
  };
  const amountButton = (value: string, sum = false) => {
    const selected = compareMoney(String(current ?? ""), value) === 0;
    return <button type="button" key={value} aria-label={(sum ? "使用合计 ¥" : "使用 ¥") + value}
      aria-pressed={selected} disabled={componentDisabled} onClick={() => apply(value, sum)}>
      {selected && <CheckOutlined aria-hidden />}{sum && "合计 "}¥{value}
    </button>;
  };
  return <div className="fund-proof-result">
    {rows.filter(row => row.candidates.length > 1).map(row => (
      <div key={row.index} className="fund-proof-amounts">
        <span>第 {row.index + 1} 张选金额</span>
        {row.candidates.map(value => <button type="button" key={value} disabled={componentDisabled}
          aria-pressed={row.choice === value} onClick={() => setRows(rows.map(item =>
            item === row ? { ...item, choice: value } : item))}>¥{value}</button>)}
      </div>
    ))}
    {total && <div className="fund-proof-amounts">
      <span>识别金额</span>
      {rows.length > 1 && amountButton(total, true)}
      {[...new Set(rows.map(row => row.choice!))].map(value => amountButton(value))}
    </div>}
    {missed > 0 && <span role="status">{missed} 张凭证未识别出金额，请手动填写总额</span>}
    {filled && total && current === total && <span role="status">已填入识别金额，请核对后提交</span>}
  </div>;
}
