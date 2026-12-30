import { mapEvidence } from "@/shared/forms/evidence/evidenceBatch";
import { CheckOutlined } from "@ant-design/icons";
import { ConfigProvider, Form } from "antd";
import { useLayoutEffect, useRef, useState } from "react";
import { normalizeError } from "@/shared/api/client";
import { attachmentsApi } from "@/shared/api/attachments.api";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { isEvidenceVideo } from "@/shared/forms/evidence/accountEvidence";

import { compareMoney, sumMoney } from "@/shared/lib/money";

type Suggestion = { candidates: string[]; choice?: string };
type Picture = Suggestion & { index: number; excluded?: boolean; problem?: string };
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
  const cache = useRef(new Map<string, Suggestion>());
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
      const errors = new Map<string, string>();
      await mapEvidence(missing, signal, async image => {
        try {
          const { amounts, requires_confirmation } = await attachmentsApi.recognizeAmount(image, signal);
          if (!session.isCurrent(token)) return;
          cache.current.set(image, {
            candidates: amounts,
            choice: amounts.length === 1 && requires_confirmation === false ? amounts[0] : undefined,
          });
        } catch (error) {
          if (!session.isCurrent(token)) return;
          errors.set(image, normalizeError(error).message.includes("超时") ? "识别超时" : "识别失败");
        }
      });
      if (!session.isCurrent(token)) return;
      setRows(pictures.map(({ image, index }) => {
        const result = cache.current.get(image);
        if (result?.candidates.length) return { index, ...result };
        return { index, candidates: [], problem: errors.get(image) ?? "未识别出金额" };
      }));
    };
    void recognize();
    return session.invalidate;
  }, [images, reading, session, amountField]);

  const included = rows?.filter(row => !row.excluded) ?? [];
  const total = included.length && included.every(row => row.choice) ? sumMoney(included.map(row => row.choice)) : null;
  useLayoutEffect(() => {
    const value = String(form.getFieldValue(amountField) ?? "").trim();
    const previous = automatic.current;
    const owned = previous !== null && value === previous && !form.isFieldTouched(amountField);
    if (!owned && (value || form.isFieldTouched(amountField))) {
      setFilled(false);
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
  const multiple = rows.length > 1;
  const choose = (row: Picture, value?: string) => {
    setRows(rows.map(item => item === row ? { ...item, choice: value ?? row.choice, excluded: !value && !row.excluded } : item));
  };
  const selected = total !== null && compareMoney(String(current ?? ""), total) === 0;
  const apply = (value: string) => {
    automatic.current = value;
    setFilled(true);
    form.setFields([{ name: amountField, value, touched: false, errors: [] }]);
  };
  return <div className="fund-proof-result">
    {rows.map(row => (
      <div key={row.index} className="fund-proof-amounts">
        <span>{multiple && `第 ${row.index + 1} 张`}{row.problem ?? (multiple ? "选金额" : "识别金额")}</span>
        {row.candidates.map(value => <button type="button" key={value} disabled={componentDisabled}
          aria-pressed={multiple ? !row.excluded && row.choice === value : compareMoney(String(current ?? ""), value) === 0}
          onClick={() => { choose(row, value); if (!multiple) apply(value); }}>¥{value}</button>)}
        {multiple && <button type="button" aria-pressed={!!row.excluded} disabled={componentDisabled}
          onClick={() => choose(row)}>{row.excluded ? "已排除" : "不计入"}</button>}
      </div>
    ))}
    {multiple && total && <div className="fund-proof-amounts">
      <button type="button" aria-pressed={selected} disabled={componentDisabled}
        onClick={() => apply(total)}>{selected && <CheckOutlined aria-hidden />}合计 ¥{total}</button>
    </div>}
    {included.some(row => row.problem) && <span role="status">请核对凭证并手动填写总额</span>}
    {filled && current === automatic.current && <span role="status">已填入识别金额，请核对后提交</span>}
  </div>;
}
