import type { AiFinderSample } from "../../shared/api/aiFinder.api";

export type SimilarPair = { first: AiFinderSample; second: AiFinderSample; score: number };

export function findCrossGroupSimilar(samples: AiFinderSample[]): SimilarPair[] {
  const items = samples.filter((sample) => sample.status !== "rejected").map((sample) => {
    const text = sample.requirement.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
    return { sample, grams: new Set(Array.from({ length: Math.max(0, text.length - 1) }, (_, i) => text.slice(i, i + 2))) };
  });
  const pairs: SimilarPair[] = [];
  // 只计入共享二元片段的后续样本，仍按原始 i、j 顺序输出同分结果。
  const postings = new Map<string, number[]>();
  const groups = items.map(({ sample }) => sample.purpose === "eval" ? "test" : sample.purpose);
  for (let i = items.length - 1; i >= 0; i--) {
    for (const gram of items[i].grams) {
      const ids = postings.get(gram);
      if (ids) ids.push(i);
      else postings.set(gram, [i]);
    }
  }
  const hits = new Uint32Array(items.length);
  for (const [i, a] of items.entries()) {
    const touched: number[] = [];
    const remaining = items.length - i - 1;
    const sparseLimit = Math.ceil(remaining / 8);
    for (const gram of a.grams) {
      const ids = postings.get(gram)!;
      ids.pop();
      for (const j of ids) if (groups[j] !== groups[i] && hits[j]++ === 0 && touched.length <= sparseLimit) touched.push(j);
    }
    const collect = (j: number) => {
      if (!hits[j]) return;
      const b = items[j];
      const score = 2 * hits[j] / (a.grams.size + b.grams.size);
      hits[j] = 0;
      if (score >= 0.72) pairs.push({ first: a.sample, second: b.sample, score });
    };
    if (touched.length <= sparseLimit) touched.sort((a, b) => a - b).forEach(collect);
    else for (let j = i + 1; j < items.length; j++) collect(j);
  }
  return pairs.sort((a, b) => b.score - a.score);
}
