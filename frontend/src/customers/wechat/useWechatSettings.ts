import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useCallback, useEffect, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { optionSetsApi } from "../../shared/api/options.api";
import type { OptionItem } from "../../shared/api/types/common";
import { wechatApi, type RecognitionSettings, type WechatBusinessRule, type WechatConversation } from "../../shared/api/wechat.api";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { useSession } from "../../shared/state/session";

export function useWechatSettings(active: boolean, view: string, showMoreFilters: boolean, target: WechatConversation | null) {
  const { can } = useSession();
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const autoActive = active && view !== "sync" && can("wechat.manage");
  const settingsRequest = useRecoverableQuery(autoActive);
  const [businessRules, setBusinessRules] = useState<WechatBusinessRule[] | null>(null);
  const [rulesError, setRulesError] = useState("");
  const [followupStatuses, setFollowupStatuses] = useState<OptionItem[] | null>(null);
  const [followupStatusError, setFollowupStatusError] = useState("");
  const [recognition, setRecognition] = useState<RecognitionSettings | null>(null);
  const [recognitionError, setRecognitionError] = useState("");
  const recognitionActive = active && Boolean(target);
  const filtersActive = active && view === "conversations" && showMoreFilters;
  const statusesActive = filtersActive || recognitionActive;
  const recognitionRequest = useRecoverableQuery(recognitionActive);
  const rulesRequest = useRecoverableQuery(filtersActive);
  const followupStatusRequest = useRecoverableQuery(statusesActive);
  const loadSettings = useCallback(async () => {
    const token = settingsRequest.start(); setSettingsError("");
    try {
      const result = await wechatApi.autoSettings();
      if (settingsRequest.isCurrent(token)) setAutoEnabled(result.auto_enabled);
    } catch (err) {
      settingsRequest.onFailure(token, err, loadSettings);
      if (settingsRequest.isCurrent(token)) { setAutoEnabled(false); setSettingsError(normalizeError(err).message); }
    }
  }, [settingsRequest]);
  useEffect(() => { if (autoActive) void loadSettings(); }, [autoActive, loadSettings]);
  const loadRecognition = useCallback(async () => {
    const token = recognitionRequest.start();
    setRecognitionError("");
    try {
      const result = await wechatApi.recognitionSettings();
      if (recognitionRequest.isCurrent(token)) setRecognition(result);
    } catch (err) {
      if (!recognitionRequest.isCurrent(token)) return;
      recognitionRequest.onFailure(token, err, loadRecognition);
      setRecognition(null);
      setRecognitionError(normalizeError(err).message);
    }
  }, [recognitionRequest]);
  useEffect(() => { if (recognitionActive) void loadRecognition(); }, [recognitionActive, loadRecognition]);
  const loadRules = useCallback(async () => {
    const token = rulesRequest.start(); setRulesError("");
    try { const result = await wechatApi.leadRules(); if (rulesRequest.isCurrent(token)) setBusinessRules(result.business_types); }
    catch (err) {
      rulesRequest.onFailure(token, err, loadRules);
      if (rulesRequest.isCurrent(token)) { setBusinessRules(null); setRulesError(normalizeError(err).message); }
    }
  }, [rulesRequest]);
  useEffect(() => { if (filtersActive) void loadRules(); }, [filtersActive, loadRules]);
  const loadFollowupStatuses = useCallback(async () => {
    const token = followupStatusRequest.start(); setFollowupStatusError("");
    try { const result = await optionSetsApi.get("WECHAT_FOLLOWUP_STATUS"); if (followupStatusRequest.isCurrent(token)) setFollowupStatuses(result.options ?? []); }
    catch (err) {
      followupStatusRequest.onFailure(token, err, loadFollowupStatuses);
      if (followupStatusRequest.isCurrent(token)) { setFollowupStatuses(null); setFollowupStatusError(normalizeError(err).message); }
    }
  }, [followupStatusRequest]);
  useEffect(() => { if (statusesActive) void loadFollowupStatuses(); }, [statusesActive, loadFollowupStatuses]);
  const refreshFollowupStatuses = useCallback(async () => { if (statusesActive) await loadFollowupStatuses(); }, [statusesActive, loadFollowupStatuses]);
  useReferenceRefresh("optionSets", refreshFollowupStatuses);
  return {
    autoEnabled, settingsError, businessRules, rulesError, followupStatuses, followupStatusError,
    recognition, recognitionError, loadSettings, loadRecognition, loadRules, loadFollowupStatuses
  };
}
