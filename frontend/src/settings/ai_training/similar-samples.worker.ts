import { findCrossGroupSimilar } from "./similar-samples";
import type { AiFinderSample } from "../../shared/api/aiFinder.api";

self.onmessage = (event: MessageEvent<AiFinderSample[]>) => {
  self.postMessage(findCrossGroupSimilar(event.data));
};
