import { GoogleGenAI } from "@google/genai";
import { wrapGoogleGenAI } from "neatlogs";
import type { FunctionCall, MultiProvidersPayload, MultiProvidersResponse } from "../../types";

export async function geminiIntegration(data: MultiProvidersPayload): Promise<MultiProvidersResponse> {
  if (data.provider !== "gemini") throw new Error("satisfying TS");

  const { contents, model, config, onDelta, signal } = data;

  const client = wrapGoogleGenAI(new GoogleGenAI({}));

  const stream = await client.models.generateContentStream({
    contents,
    model,
    config: { ...config, ...(signal ? { abortSignal: signal } : {}) },
  });

  let totalToken = 0;
  const toolCalls: FunctionCall[] = [];
  let streamingText = "";
  let thoughtSignature: string | undefined;

  for await (const event of stream) {
    const parts = event?.candidates?.[0]?.content?.parts ?? [];

    if (event.usageMetadata && typeof event.usageMetadata.totalTokenCount === "number") {
      totalToken += event.usageMetadata.totalTokenCount;
    }

    for (const part of parts) {
      if (part.thoughtSignature) thoughtSignature = part.thoughtSignature;

      if (part.functionCall) {
        toolCalls.push(part.functionCall as unknown as FunctionCall);
      } else if (
        typeof part.text === "string" &&
        !part.text.includes("non-text") &&
        toolCalls.length === 0
      ) {
        streamingText += part.text;
        onDelta?.(part.text);
      }
    }
  }

  return {
    moreFunctionCall: toolCalls.length > 0,
    streamingText,
    toolToCall: toolCalls[0],
    toolCalls,
    totalToken,
    thoughtSignature,
  };
}
