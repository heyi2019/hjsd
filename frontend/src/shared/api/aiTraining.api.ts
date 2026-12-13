import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

export type TrainingFeature = "finder" | "acquisition" | "artwork" | "description";
export type TrainingFeedback = "adopt" | "correct" | "sample";
export type TrainingStatus = "pending" | "approved" | "withdrawn";

export interface TrainingDraft {
  game_id: number | null;
  input: string;
  output: string;
  correction: string;
  feedback: TrainingFeedback;
}

export interface TrainingSample extends TrainingDraft {
  id: string;
  version: number;
  status: TrainingStatus;
  accurate: boolean | null;
  updated_at: string;
  updated_by: string;
}

export interface TrainingStats {
  total: number;
  pending: number;
  approved: number;
  withdrawn: number;
  adopted: number;
  corrected: number;
  evaluated: number;
  accurate: number;
  accuracy: number | null;
  adoption_rate: number | null;
  correction_rate: number | null;
}

export interface TrainingLibrary { items: TrainingSample[]; stats: TrainingStats }

const base = (feature: TrainingFeature) => "/ai-training/" + feature;
const path = (feature: TrainingFeature, sample: TrainingSample) => base(feature) + "/" + encodeURIComponent(sample.id);

export const aiTrainingApi = {
  list: async (feature: TrainingFeature) =>
    (await api.get<TrainingLibrary>(base(feature), { bypassCache: true } as CacheAwareRequestConfig)).data,
  create: async (feature: TrainingFeature, draft: TrainingDraft, request_id: string) =>
    (await api.post<TrainingSample>(base(feature), { ...draft, request_id })).data,
  edit: async (feature: TrainingFeature, sample: TrainingSample, draft: TrainingDraft) =>
    (await api.put<TrainingSample>(path(feature, sample), { ...draft, version: sample.version })).data,
  review: async (feature: TrainingFeature, sample: TrainingSample, status: Exclude<TrainingStatus, "pending">) =>
    (await api.post<TrainingSample>(path(feature, sample) + "/review", { status, version: sample.version })).data,
  evaluate: async (feature: TrainingFeature, sample: TrainingSample, accurate: boolean) =>
    (await api.post<TrainingSample>(path(feature, sample) + "/evaluate", { accurate, version: sample.version })).data,
};
