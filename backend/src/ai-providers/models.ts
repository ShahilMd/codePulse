import type { providers } from "../types";

/**
 * Fallback models, used when a caller does not pick one. The TUI always lets
 * you pick, these only kick in for programmatic calls.
 */
export const DEFAULT_MODELS: Record<providers, string> = {
  gemini: "gemini-3.5-flash",
  openai: "gpt-5.6",
  openrouter: process.env.OPENROUTER_DEFAULT_MODEL ?? "recursive/flint-v1.1:free",
};
