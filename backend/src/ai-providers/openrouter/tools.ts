import type { ChatCompletionTool } from "openai/resources/chat/completions";
import type { FunctionTool } from "../../types";

/**
 * CodePulse keeps one flat tool definition (the OpenAI *Responses* shape) and
 * converts it per provider. OpenRouter expects the nested chat-completions
 * shape, and `strict` is dropped on purpose: a lot of the free endpoints reject
 * strict schemas outright.
 */
export function toChatCompletionsTools(tools: FunctionTool[]): ChatCompletionTool[] {
  return tools.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      ...(tool.parameters ? { parameters: tool.parameters } : {}),
    },
  }));
}
