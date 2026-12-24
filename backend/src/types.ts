import { type GenerateContentConfig, type Part } from "@google/genai";
import { z } from "zod";

export type ToolNames =
  | "READ"
  | "WRITE"
  | "EDIT"
  | "GLOB"
  | "GREP"
  | "LS"
  | "BASH"
  | "ASK_QUESTION"
  | "CREATE_PLAN"
  | "UPDATE_PLAN"
  | "SAVE_MEMORY"
  | "DELETE_MEMORY"
  | "GET_MEMORY";

export type FunctionCall =  {
    /** Optional. The unique id of the function call. If populated, the client to execute the `function_call` and return the response with the matching `id`. */
    id?: string;
    /** Optional. The function parameters and values in JSON object format. See FunctionDeclaration.parameters for parameter details. */
    args?: Record<string, unknown>;
    /** Optional. The name of the function to call. Matches FunctionDeclaration.name. */
    name?: ToolNames;
}

export interface FunctionTool {
  name: ToolNames;

  parameters: { [key: string]: unknown } | null;

  strict: boolean | null;

  type: 'function';

  // can remove too
  defer_loading?: boolean;

  description?: string | null;
}

export type providers = "gemini" | "openai" | "openrouter";

/**
 * How much autonomy the agent has for a turn.
 * - ask: shell commands need approval (safe read-only commands are auto-approved)
 * - auto: run everything except catastrophic/destructive commands
 * - readonly: inspect only — no writes or mutating shell commands
 * - plan: readonly plus plan tools, for proposing work before execution
 */
export type PermissionMode = "ask" | "auto" | "readonly" | "plan";

export type GeminiTurn = {
  role: "user" | "model";
  parts: Part[];
};

export type OpenaiMessage = {
  role: "user" | "system" | "assistant";
  content: string;
};

/** Native Responses API function call item (also stored in history). */
export type OpenaiFunctionCall = {
  type: "function_call";
  call_id: string;
  name: string;
  arguments: string;
};

/** Native Responses API function call result item. */
export type OpenaiFunctionCallOutput = {
  type: "function_call_output";
  call_id: string;
  output: string;
};

/** Legacy sessions stored tool calls as system/user text, so keep those valid too. */
export type OpenaiTurn = OpenaiMessage | OpenaiFunctionCall | OpenaiFunctionCallOutput;

export type OpenRouterToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    /** JSON encoded string, exactly how OpenAI/OpenRouter wants it */
    arguments: string;
  };
};

/** OpenRouter speaks plain OpenAI style chat-completions messages */
export type OpenRouterTurn =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: OpenRouterToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type Memory = {
  id: string
  fact: string
}

export type MessageType = {
  gemini: GeminiTurn[]
  openai: OpenaiTurn[]
  openrouter: OpenRouterTurn[]
}

// sessionId => Messages
export type Messages = Record<string, MessageType>;

// projectId (for now path of the project) => memories
export type Memories = Record<string, Memory[]>;

export type GeminiProviderPayload = {
  provider: "gemini",
  model: string,
  contents: GeminiTurn[]
  config?: GenerateContentConfig;
  /** called with every text delta so a TUI can render live */
  onDelta?: (delta: string) => void;
  signal?: AbortSignal;
}

export type OpenAiProviderPayload = {
  provider: "openai",
  model: string
  input: OpenaiTurn[]
  tools: FunctionTool[]
  onDelta?: (delta: string) => void;
  signal?: AbortSignal;
}

export type OpenRouterProviderPayload = {
  provider: "openrouter",
  model: string
  input: OpenRouterTurn[]
  tools: FunctionTool[]
  onDelta?: (delta: string) => void;
  signal?: AbortSignal;
}

export type GeminiProviderResponse = {
  provider: "gemini", 
  totalToken: number,
  toolToCall?: FunctionCall,
  toolCalls?: FunctionCall[],
  streamingText?: string,
  moreFunctionCall: boolean,
  thoughtSignature?: string
}

export type MultiProvidersPayload = GeminiProviderPayload | OpenAiProviderPayload | OpenRouterProviderPayload

export type MultiProvidersResponse = {
  totalToken: number,
  toolToCall?: FunctionCall,
  /** All tool calls returned by the model in this step (Parallel tool calls supported). */
  toolCalls?: FunctionCall[],
  streamingText?: string,
  moreFunctionCall: boolean,
  thoughtSignature?: string
}

export const ConversationSummarySchema = z.object({
  summary: z
    .string()
    .describe("A concise summary of the conversation so far"),

  keyPoints: z
    .array(
      z.string()
    )
    .describe("Important facts, decisions, and context from the conversation"),

  currentTask: z
    .string()
    .describe("The task or problem the user is currently working on"),
});

export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;

export type PlanStepStatus = "pending" | "in_progress" | "done";

export type PlanStep = {
  text: string;
  status: PlanStepStatus;
};

export type PlanState = {
  summary: string;
  steps: PlanStep[];
};

/** Long-lived metadata for a saved conversation, stored beside the messages. */
export type SessionMeta = {
  id: string;
  title?: string;
  createdAt: number;
  updatedAt: number;
  provider?: providers;
  model?: string;
  turns?: number;
};

/** Events the agent loop emits so a TUI can render progress live */
export type AgentEvent =
  | { type: "status"; message: string }
  | { type: "assistant_delta"; text: string }
  | { type: "assistant_done"; text: string }
  | { type: "tool"; name: ToolNames; args: Record<string, unknown>; id?: string }
  | {
      type: "tool_done";
      name: ToolNames;
      ok: boolean;
      denied?: boolean;
      exitCode?: number | null;
      durationMs?: number;
      summary?: string;
      id?: string;
    }
  | { type: "plan"; summary: string; steps: PlanStep[] }
  | { type: "mode"; mode: PermissionMode }
  | { type: "tokens"; tokens: number }
  | { type: "cancelled" }
  | { type: "error"; message: string };

/** Everything a caller can hand to agentLoop to customize a turn */
export type AgentOptions = {
  /** model id to use for this provider (openrouter model slug, gpt-x, gemini-x) */
  model?: string;
  /** replaces readline.askQuestion (used by the TUI) */
  ask?: (question: string) => Promise<string>;
  /** live progress callbacks */
  onEvent?: (event: AgentEvent) => void;
  /** aborts the in-flight turn (provider stream, tool call, retry waits) */
  signal?: AbortSignal;
  /** alternative model ids to try if the primary OpenRouter model is rate-limited/unavailable */
  fallbackModels?: string[];
  /** override the default tool-step budget */
  maxSteps?: number;
  /** how much autonomy this turn gets (defaults to project config, then "ask") */
  permissionMode?: PermissionMode;
};

/** A model CodePulse can drive */
export type ModelChoice = {
  /** what gets sent to the provider */
  id: string;
  /** short label for the menu */
  label: string;
  provider: providers;
  /** human readable context window / notes shown in the menu */
  hint?: string;
};
