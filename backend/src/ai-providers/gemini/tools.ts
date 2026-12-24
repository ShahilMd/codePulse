import type { Tool } from "@google/genai";
import { TOOL_DEFINITIONS } from "../tool-definitions";

/** Gemini declarations don't accept JSON-schema keywords like additionalProperties. */
function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== "object") return schema;

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "additionalProperties" || key === "strict") continue;
    out[key] = toGeminiSchema(value);
  }
  return out;
}

const toolDefinitions = [
  {
    functionDeclarations: TOOL_DEFINITIONS.map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      parameters: toGeminiSchema(tool.parameters),
    })),
  },
];

// the literals stay lowercase for the REST API, so bridge them to the SDK type
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
export const TOOLS = toolDefinitions as unknown as Tool[];
