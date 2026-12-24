import type { FunctionCall, MultiProvidersPayload, MultiProvidersResponse } from "../../types";
import { OpenAI } from "openai";
import { wrapOpenAI } from "neatlogs";

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return { raw };
  }
}

export async function openaiIntegration(data: MultiProvidersPayload): Promise<MultiProvidersResponse> {
  if (data.provider !== "openai") throw new Error("satisfying TS");

  let moreFunctionCall = false;
  let streamingText = "";
  let totalToken = 0;
  const toolCalls: FunctionCall[] = [];

  const { input, model, tools, onDelta, signal } = data;

  const openai = wrapOpenAI(new OpenAI());

  const stream = await openai.responses.create({ input, model, tools, stream: true }, { signal });

  for await (const event of stream) {
    if (event.type === "response.completed") {
      totalToken += event?.response.usage?.total_tokens ?? 0;
    }

    if (event.type === "response.output_text.delta") {
      streamingText += event.delta;
      onDelta?.(event.delta);
    } else if (event.type === "response.output_item.done") {
      if (event.item.type === "function_call") {
        moreFunctionCall = true;
        toolCalls.push({
          args: parseArgs(event.item.arguments),
          id: event.item.call_id ?? event.item.id,
          name: event.item.name as FunctionCall["name"],
        });
      }
    }
  }

  return {
    moreFunctionCall,
    totalToken,
    streamingText,
    toolToCall: toolCalls[0],
    toolCalls,
  };
}
