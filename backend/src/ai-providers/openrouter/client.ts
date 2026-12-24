import { OpenAI } from "openai";
import { wrapOpenAI } from "neatlogs";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export function getOpenRouterKey(): string {
  const key = process.env.OPEN_ROUTER_API_KEY;

  if (!key) {
    throw new Error(
      "OPEN_ROUTER_API_KEY is missing. Add it to backend/.env to use OpenRouter models."
    );
  }

  return key;
}

/** OpenAI SDK pointed at OpenRouter (same chat-completions wire format) */
export function openrouterClient() {
  return wrapOpenAI(
    new OpenAI({
      baseURL: OPENROUTER_BASE_URL,
      apiKey: getOpenRouterKey(),
      defaultHeaders: {
        // OpenRouter uses these for its public model rankings
        "HTTP-Referer": "https://github.com/codepulse",
        "X-Title": "CodePulse",
      },
    })
  );
}
