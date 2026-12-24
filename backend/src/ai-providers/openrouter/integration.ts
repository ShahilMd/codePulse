import type {
  FunctionCall,
  MultiProvidersPayload,
  MultiProvidersResponse,
} from "../../types";
import { openrouterClient } from "./client";
import { toChatCompletionsTools } from "./tools";

type PendingToolCall = {
  id: string;
  name: string;
  arguments: string;
};

/**
 * OpenRouter only speaks the chat-completions API (no /responses), so this is
 * a separate streaming path from the OpenAI integration.
 */
export async function openrouterIntegration(
  data: MultiProvidersPayload
): Promise<MultiProvidersResponse> {
  if (data.provider !== "openrouter") throw new Error("satisfying TS");

  const { input, model, tools, onDelta, signal } = data;

  let moreFunctionCall = false;
  let streamingText = "";
  let totalToken = 0;
  let toolCalls: FunctionCall[] | undefined;

  const client = openrouterClient();

  const stream = await client.chat.completions.create(
    {
      model,
      messages: input,
      tools: toChatCompletionsTools(tools),
      stream: true,
      stream_options: { include_usage: true },
    },
    { signal }
  );

  // tool call arguments arrive chunk by chunk, so we buffer them per index
  const pending = new Map<number, PendingToolCall>();

  for await (const chunk of stream) {
    const choice = chunk.choices[0];

    if (chunk.usage) totalToken = chunk.usage.total_tokens ?? totalToken;

    const delta = choice?.delta;
    if (!delta) continue;

    if (typeof delta.content === "string" && delta.content.length > 0) {
      streamingText += delta.content;
      onDelta?.(delta.content);
    }

    for (const call of delta.tool_calls ?? []) {
      const index = call.index ?? 0;
      const entry = pending.get(index) ?? {
        id: call.id ?? `call_${index}`,
        name: "",
        arguments: "",
      };

      if (call.id) entry.id = call.id;
      if (call.function?.name) entry.name += call.function.name;
      if (call.function?.arguments) entry.arguments += call.function.arguments;

      pending.set(index, entry);
    }
  }

  const calls = [...pending.entries()]
    .sort(([a], [b]) => a - b)
    .filter(([, entry]) => entry.name.length > 0)
    .map(([, entry]) => {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(entry.arguments || "{}");
      } catch {
        // a model occasionally emits partial JSON - hand back what we got
        args = { raw: entry.arguments };
      }
      return { id: entry.id, name: entry.name as FunctionCall["name"], args };
    });

  if (calls.length > 0) {
    moreFunctionCall = true;
    toolCalls = calls;
  }

  return { moreFunctionCall, totalToken, streamingText, toolToCall: toolCalls?.[0], toolCalls };
}
