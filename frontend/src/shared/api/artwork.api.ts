import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

export type Runtime = { provider: string | null; status: string; mode: string | null; game_id: number | null; game: string };
export type Job = {
  review?: "pending" | "approved" | "withdrawn" | null;
  id: number; kind: "LEARN" | "GENERATE" | "DESCRIBE"; status: string; preview_id: number | null; description_preview?: string;
  created_by: string; created_at: string; step: string; revision: number; error: string; recovery: string;
};
export type ListingDetails = Partial<Record<"price" | "code" | "server" | "camp" | "closing", string>>;
export type DescriptionSample = {
  id: number; revision: number; created_by: string; original: string; target: string; enabled: boolean; review?: Job["review"];
  model: { order: string[]; marks: Record<string, string>; separators: Record<string, string> };
};
export type Detail = Job & {
  game_id?: number | null;
  inputs: number[]; instructions: string; versions: number[]; output_id?: number;
  result: {
    style?: { columns?: number; featured?: number; background?: string; gap?: number };
    evidence?: { name?: string }[];
    training_sample_id?: string; training_sample_version?: number;
    training_id?: number; extracted_text?: string; text_indices?: number[]; listing_details?: ListingDetails; summary?: string; description?: string; description_editor?: string; techniques?: string[]; warnings?: string[]; references?: number[] };
};
export type Library = {items: Job[]; total: number};
export type UploadPurpose = "ACCOUNT" | "REFERENCE" | "PAIRED";
export function requestKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
}

export async function artworkRead<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (await api.get<T>("/artwork" + path, { signal, bypassCache: true } as CacheAwareRequestConfig)).data;
}

export async function artworkWrite(path: string, data: unknown, key: string) {
  return (await api.post<{ id: number }>("/artwork/" + path, data, {
    headers: { "Idempotency-Key": key }, timeout: 60000,
  })).data.id;
}

export function uploadImage(file: File, purpose: UploadPurpose, key: string) {
  const data = new FormData();
  data.append("file", file);
  data.append("purpose", purpose);
  return artworkWrite("assets", data, key);
}

export async function artworkImage(id: number, preview = false, signal?: AbortSignal) {
  const suffix = preview ? "?variant=preview" : "";
  const response = await api.get<Blob>(`/artwork/assets/${id}/content${suffix}`, {
    signal, responseType: "blob", bypassCache: true,
  } as CacheAwareRequestConfig);
  return response.data;
}

export interface ModelConfig {
  id: number; enabled: boolean; reference?: string;
  mode: "CLOUD" | "LOCAL"; endpoint: string; model: string; image_model: string; device_id?: number; has_api_key?: boolean;
}
export interface Settings {
  models: ModelConfig[]; deepseek_model?: string; default_id: number | null;
  revision: number; mode: ModelConfig["mode"]; providers: Record<string, string>; CLOUD?: ModelConfig; LOCAL?: ModelConfig;
}
export interface Device { id: number; name: string; paired: boolean; online: boolean }
export interface Connection { status: string; error?: string; result: {summary?: string} }
export interface Usage {
  job_id: number; model: string; kind: string; mode: string; status: string; created_at: string;
  usage: { total_tokens?: number; cost?: string; currency?: string; source?: string };
}
export async function artworkSettings<T>(path: string, data?: unknown, method = data === undefined ? "GET" : "POST") {
  return (await api.request<T>({ method, data, url: "/artwork-settings/" + path,
    bypassCache: true } as CacheAwareRequestConfig)).data;
}

export type SkinValue = { game_id?: number; name: string; quality: string; priority: number; source: string; revision: number };
export async function saveSkin(row: SkinValue) {
  const { revision, ...values } = row;
  await api.put("/artwork/skin-values", { ...values, expected_revision: revision });
}

export interface OpenAINetwork {
  revision: number;
  mode: "AUTO" | "CLOUD" | "DEVICE";
  devices: { id: string; name: string; approved: boolean; online: boolean }[];
}
