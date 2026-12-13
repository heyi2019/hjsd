import { api } from "./client";
import type { TrainingFeature } from "./aiTraining.api";

export type Library = { game: number } | { feature: TrainingFeature } | "phrases";

export async function importLibrary(target: Library, items: unknown[]) {
  const base = target === "phrases" ? "/ai-finder/samples" : "game" in target
    ? "/game-types/" + target.game + "/catalog" : "/ai-training/" + target.feature;
  return (await api.post<{ created: number; skipped: number }>(base + "/import", { items }, { timeout: 120000 })).data;
}
