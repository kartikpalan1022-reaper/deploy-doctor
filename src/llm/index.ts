import type { Config } from "../config.js";
import { GeminiClient } from "./gemini.js";

export { GeminiClient, GeminiError } from "./gemini.js";
export type { PatchProposal, PatchRequest, PatchFileInput } from "./gemini.js";

export function createPatchModel(config: Config): GeminiClient {
  if (!config.geminiApiKey) {
    throw new Error("GEMINI_API_KEY is not set: the patch step cannot run");
  }
  return new GeminiClient({
    apiKey: config.geminiApiKey,
    model: config.geminiModel,
    fallbackModels: config.geminiFallbackModels,
  });
}
