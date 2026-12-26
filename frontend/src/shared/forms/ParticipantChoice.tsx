import { Alert, Radio, Space, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { ErrorBanner } from "../ui/ErrorBanner";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { counterpartiesApi } from "../api/counterparties.api";
import { customersApi } from "../api/customers.api";
import type { ParticipantResolution, PartyContacts } from "../api/types/customers";
import { useRequestSession } from "../hooks/useLatestRequest";

type Candidate = { id: number; number: string; status: string };
type ChoicePrompt = {
  kind: "customer" | "counterparty";
  candidates: Candidate[];
  allow_new: boolean;
  allow_update: boolean;
  entered: PartyContacts & { display_name: string };
};

export function useParticipantChoice(draftKey: string | null) {
  const [prompt, setPrompt] = useState<ChoicePrompt | null>(null);
  const [decision, choose] = useState<ParticipantResolution>();
  const clear = useCallback(() => { setPrompt(null); choose(undefined); }, []);
  useEffect(clear, [clear, draftKey]);
  function handleError(error: NormalizedError, entered?: ChoicePrompt["entered"]) {
    const details = error.details;
    if (error.code !== "PARTICIPANT_CHOICE_REQUIRED" || !entered || !Array.isArray(details?.candidates)
      || (details.kind !== "customer" && details.kind !== "counterparty")) return false;
    choose(undefined);
    setPrompt({ kind: details.kind, candidates: details.candidates, allow_new: details.allow_new === true,
      allow_update: details.allow_update === true, entered });
    return true;
  }
  return { prompt, decision, choose, clear, handleError, needsChoice: Boolean(prompt && !decision) };
}

const contactLabels = { contact_name: "联系人", phone: "手机", wechat: "微信", qq: "QQ" } as const;
const contactKeys = Object.keys(contactLabels) as (keyof typeof contactLabels)[];
function describe(contacts: PartyContacts, kind: ChoicePrompt["kind"]) {
  return contactKeys.filter((key) => contacts[key]).map((key) => {
    const label = key === "contact_name" && kind === "counterparty" ? "公司名" : contactLabels[key];
    return `${label} ${contacts[key]}`;
  }).join("，") || "未填写联系方式";
}

function CandidateOption({ prompt, candidate, choose, disabled }: {
  prompt: ChoicePrompt; candidate: Candidate; choose: (choice: ParticipantResolution) => void; disabled: boolean;
}) {
  const [contacts, setContacts] = useState<PartyContacts | null>(null);
  const [error, setError] = useState<NormalizedError | null>(null);
  const [attempt, retry] = useState(0);
  const session = useRequestSession(prompt);
  useEffect(() => {
    const token = session.start();
    setContacts(null);
    setError(null);
    const load = prompt.kind === "customer" ? customersApi.get(candidate.id) : counterpartiesApi.get(candidate.id, true);
    void load.then((record) => {
      if (session.isCurrent(token)) setContacts(Object.fromEntries(contactKeys.map((key) => [key, record[key] ?? null])));
    }).catch((cause) => { if (session.isCurrent(token)) setError(normalizeError(cause)); });
  }, [prompt, candidate.id, attempt, session]);
  const active = candidate.status === "ACTIVE";
  return <div>
    <div><Typography.Text>{candidate.number} · {contacts ? describe(contacts, prompt.kind) : error ? "无法读取档案" : "正在读取档案…"}{active ? "" : "（不可使用）"}</Typography.Text></div>
    <ErrorBanner error={error} onRetry={() => retry(attempt + 1)} />
    <Radio value={`USE-${candidate.id}`} disabled={disabled || !contacts || !active}
      onChange={() => choose({ action: "USE", record_id: candidate.id })}>使用档案 {candidate.number}，保留原资料</Radio>
    {prompt.allow_update && contacts && active && contactKeys.some((key) => prompt.entered[key] && prompt.entered[key] !== contacts[key]) &&
      <Radio value={`UPDATE-${candidate.id}`} onChange={() => choose({
        action: "UPDATE", record_id: candidate.id, expected_contacts: contacts,
      })}>更新档案 {candidate.number} 并使用</Radio>}
  </div>;
}

export function ParticipantChoice({ choice, disabled, counterpartyLabel = "供货方" }: {
  choice: ReturnType<typeof useParticipantChoice>;
  disabled: boolean;
  counterpartyLabel?: string;
}) {
  const { prompt, decision, choose } = choice;
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => { if (prompt) container.current?.focus(); }, [prompt]);
  if (!prompt) return null;
  const value = decision && (decision.action === "NEW" ? "NEW" : `${decision.action}-${decision.record_id}`);
  return <div ref={container} tabIndex={-1}><Alert type="warning" showIcon message={`核对同名${prompt.kind === "customer" ? "客户" : counterpartyLabel}「${prompt.entered.display_name}」`}
    description={<Space direction="vertical">
      <div>本次填写 · {describe(prompt.entered, prompt.kind)}</div>
      <Radio.Group value={value} disabled={disabled}>
        <Space direction="vertical">
          {prompt.candidates.map((candidate) => <CandidateOption key={candidate.id} prompt={prompt} candidate={candidate} choose={choose} disabled={disabled} />)}
          {prompt.allow_new && <Radio value="NEW" onChange={() => choose({ action: "NEW" })}>另建同名档案</Radio>}
        </Space>
      </Radio.Group>
    </Space>} /></div>;
}
