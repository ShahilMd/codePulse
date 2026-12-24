import type { ModelChoice } from "../../backend/src/types";
import { OPENROUTER_BASE_URL } from "../../backend/src/ai-providers/openrouter/client";
import { DEFAULT_MODELS } from "../../backend/src/ai-providers/models";

export type ModelCatalog = {
  models: ModelChoice[];
  /** "live" when the OpenRouter catalogue was fetched, "builtin" otherwise */
  source: "live" | "builtin";
};

/**
 * Used when offline / rate limited. Every id here is a text model that
 * supports tool calling and is free on OpenRouter.
 */
const BUILTIN_MODELS: ModelChoice[] = [
  { provider: "openrouter", id: "openrouter/free", label: "OpenRouter · Free Router", hint: "auto · 200k" },
  { provider: "openrouter", id: "z-ai/glm-5.3:free", label: "Z.ai · GLM 5.3", hint: "1049k" },
  { provider: "openrouter", id: "nvidia/nemotron-3-ultra-550b-a55b:free", label: "NVIDIA · Nemotron 3 Ultra", hint: "1000k" },
  { provider: "openrouter", id: "nvidia/nemotron-3.5-lightning:free", label: "NVIDIA · Nemotron 3.5 Lightning", hint: "1000k" },
  { provider: "openrouter", id: "recursive/flint-v1.1:free", label: "Recursive · Flint 1.1", hint: "262k" },
  { provider: "openrouter", id: "google/gemma-4-31b-it:free", label: "Google · Gemma 4 31B", hint: "262k" },
  { provider: "openrouter", id: "liquid/lfm-3-1.7b:free", label: "LiquidAI · LFM3 1.7B", hint: "262k" },
];

type RemoteModel = {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  supported_parameters?: string[];
};

function isFree(model: RemoteModel): boolean {
  return model.pricing?.prompt === "0" && model.pricing?.completion === "0";
}

function supportsText(model: RemoteModel): boolean {
  const input = model.architecture?.input_modalities ?? ["text"];
  const output = model.architecture?.output_modalities ?? ["text"];
  return input.includes("text") && output.includes("text");
}

function isUsable(model: RemoteModel): boolean {
  if (!isFree(model)) return false;
  if (!supportsText(model)) return false;
  if (!model.id || model.id.startsWith("~")) return false; // alias routers
  if (model.id.includes(":batch") || model.id.includes(":tee")) return false;
  // tool-only constrained decoders never produce prose, which would strand the agent
  if (model.id.toLowerCase().includes("toolcall")) return false;
  return (model.supported_parameters ?? []).includes("tools");
}

function toChoice(model: RemoteModel): ModelChoice {
  const context = model.context_length ? `${Math.round(model.context_length / 1000)}k ctx` : "";

  return {
    provider: "openrouter",
    id: model.id,
    label: model.name?.replace(/\s*\(free\)\s*$/i, "") ?? model.id,
    hint: [context, "free"].filter(Boolean).join(" · "),
  };
}

/** Fetch every free, tool-capable text model OpenRouter currently exposes. */
export async function loadFreeModels(timeoutMs = 8000): Promise<ModelCatalog> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const response = await fetch(`${OPENROUTER_BASE_URL}/models`, {
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!response.ok) throw new Error(`OpenRouter responded ${response.status}`);

    const payload = (await response.json()) as { data?: RemoteModel[] };
    const models = (payload.data ?? []).filter(isUsable).map(toChoice);

    // the free router first: it is the most forgiving default
    models.sort((a, b) => {
      if (a.id === "openrouter/free") return -1;
      if (b.id === "openrouter/free") return 1;
      return a.label.localeCompare(b.label);
    });

    if (models.length === 0) throw new Error("no free models returned");

    return { models, source: "live" };
  } catch {
    return { models: BUILTIN_MODELS, source: "builtin" };
  }
}

/** The extra (non OpenRouter) providers, only when their keys exist. */
export function directProviderModels(): ModelChoice[] {
  const choices: ModelChoice[] = [];

  if (process.env.OPENAI_API_KEY) {
    choices.push({
      provider: "openai",
      id: DEFAULT_MODELS.openai,
      label: "OpenAI (direct)",
      hint: DEFAULT_MODELS.openai,
    });
  }

  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== "your_gemini_key") {
    choices.push({
      provider: "gemini",
      id: DEFAULT_MODELS.gemini,
      label: "Gemini (direct)",
      hint: DEFAULT_MODELS.gemini,
    });
  }

  return choices;
}
