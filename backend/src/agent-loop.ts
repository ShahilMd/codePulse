import { span, trace } from "neatlogs";
import { TOOL_IMPLEMENTATIONS } from "./tools";
import { getAgentLoopPrompt } from "./prompts/agent-loop-prompt";
import { askQuestion, bash, truncateResult } from "./utils/tool.utils";
import { loadProjectConfig, resolvePermissionMode, type ProjectConfig } from "./config";
import { auditToolCall, decideToolCall, saveBashAllow } from "./utils/permissions";
import {
  compactMessages,
  trimSessionMessages,
  MAX_SESSION_MESSAGES,
} from "./utils/ai.utils";
import { deriveSessionTitle, sessionManager } from "./manager/session.manager";
import { multiProvider } from "./ai-providers/multiProvider";
import type {
  AgentEvent,
  AgentOptions,
  FunctionCall,
  MessageType,
  MultiProvidersResponse,
  PermissionMode,
  PlanStep,
  PlanStepStatus,
  ToolNames,
  providers,
} from "./types";
import { TOOLS as GEMINI_TOOLS } from "./ai-providers/gemini/tools";
import { TOOLS as OPENAI_TOOLS } from "./ai-providers/openai/tools";
import { DEFAULT_MODELS } from "./ai-providers/models";

const DEFAULT_MAX_STEPS = 20;
const MAX_RETRIES = 3;
const MAX_FALLBACK_MODELS = 2;

class CancelledError extends Error {
  constructor(message = "cancelled") {
    super(message);
    this.name = "CancelledError";
  }
}

function resolveMaxSteps(options: AgentOptions, projectPath: string): number {
  if (typeof options.maxSteps === "number" && options.maxSteps > 0) {
    return Math.floor(options.maxSteps);
  }

  const configured = Number(process.env.CODEPULSE_MAX_STEPS);
  if (Number.isFinite(configured) && configured > 0) return Math.floor(configured);

  const fromConfig = loadProjectConfig(projectPath).maxSteps;
  return typeof fromConfig === "number" && fromConfig > 0
    ? Math.floor(fromConfig)
    : DEFAULT_MAX_STEPS;
}

function isPlanStepStatus(value: unknown): value is PlanStepStatus {
  return value === "pending" || value === "in_progress" || value === "done";
}

function normalizePlanSteps(value: unknown): PlanStep[] {
  if (!Array.isArray(value)) return [];

  return value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const record = item as { text?: unknown; status?: unknown };
      const text = typeof record.text === "string" ? record.text.trim() : "";
      if (!text) return null;
      return {
        text,
        status: isPlanStepStatus(record.status) ? record.status : "pending",
      };
    })
    .filter((step): step is PlanStep => step !== null);
}

function getErrorStatus(error: unknown): number | undefined {
  const candidate = error as
    | {
        status?: unknown;
        statusCode?: unknown;
        response?: { status?: unknown };
        error?: { code?: unknown };
      }
    | undefined;

  for (const value of [
    candidate?.status,
    candidate?.statusCode,
    candidate?.response?.status,
    candidate?.error?.code,
  ]) {
    if (typeof value === "number") return value;
  }
  return undefined;
}

function getRetryAfterMs(error: unknown): number | undefined {
  const headers = (error as { headers?: unknown } | undefined)?.headers;

  let raw: string | undefined;
  if (headers && typeof (headers as Headers).get === "function") {
    raw = (headers as Headers).get("retry-after") ?? undefined;
  } else if (headers && typeof headers === "object") {
    const map = headers as Record<string, unknown>;
    const value = map["retry-after"] ?? map["Retry-After"];
    if (typeof value === "string") raw = value;
  }

  if (!raw) return undefined;

  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(30_000, seconds * 1000);

  const date = Date.parse(raw);
  if (Number.isFinite(date)) {
    const ms = date - Date.now();
    if (ms > 0) return Math.min(30_000, ms);
  }

  return undefined;
}

function isRetryableProviderError(error: unknown): boolean {
  if (error instanceof CancelledError) return false;

  const status = getErrorStatus(error);
  if (status === 429 || status === 408 || status === 409) return true;
  if (status != null && status >= 500 && status < 600) return true;
  if (status != null && status >= 400 && status < 500) return false;

  const message = error instanceof Error ? error.message : String(error);
  return /\b(429|408|500|502|503|504)\b|rate.?limit|too many requests|temporarily unavailable|overloaded|provider returned error|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|connection.*reset/i.test(
    message
  );
}

function shortError(error: unknown): string {
  const status = getErrorStatus(error);
  if (status != null) return `HTTP ${status}`;
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 90 ? `${message.slice(0, 90)}…` : message;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError());
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** prints a readable trace when the caller did not supply its own renderer */
function consoleRenderer() {
  let streamed = false;

  return (e: AgentEvent) => {
    switch (e.type) {
      case "status":
      case "error":
        console.log(e.type === "error" ? `\x1b[31m${e.message}\x1b[0m` : `\x1b[2m${e.message}\x1b[0m`);
        break;
      case "assistant_delta":
        streamed = true;
        process.stdout.write(e.text);
        break;
      case "assistant_done":
        process.stdout.write(streamed ? "\n" : "");
        if (!streamed) console.log(e.text);
        streamed = false;
        break;
      case "tool":
        console.log(`\n\x1b[36m[tool] ${e.name}\x1b[0m ${JSON.stringify(e.args)}`);
        break;
      case "tool_done": {
        const detail = e.summary ? ` (${e.summary})` : "";
        const line = e.denied
          ? `\x1b[33m[tool denied]\x1b[0m${detail}`
          : e.ok
            ? `\x1b[32m[tool ok]\x1b[0m${detail}`
            : `\x1b[31m[tool failed]\x1b[0m${detail}`;
        console.log(line);
        break;
      }
      case "plan":
        console.log(
          `\x1b[35m[plan]\x1b[0m ${e.summary}\n${e.steps
            .map(
              (step, index) =>
                `  ${step.status === "done" ? "✓" : step.status === "in_progress" ? "▸" : "○"} ${index + 1}. ${step.text}`
            )
            .join("\n")}`
        );
        break;
      case "mode":
        console.log(`\x1b[2m[mode] ${e.mode}\x1b[0m`);
        break;
      case "tokens":
        console.log(`\x1b[2m[tokens] ${e.tokens}\x1b[0m`);
        break;
      case "cancelled":
        console.log("\x1b[33m[cancelled]\x1b[0m");
        break;
    }
  };
}

export async function agentLoop(
  input: string,
  sessionId: string,
  userSpecifiedProvider: providers,
  projectPath: string,
  options: AgentOptions = {}
) {
  return trace({ name: "agent-turn", kind: "WORKFLOW", sessionId }, () =>
    runAgentLoop(input, sessionId, userSpecifiedProvider, projectPath, options)
  );
}

type ToolCall = {
  name: ToolNames;
  args: Record<string, unknown>;
  id: string;
};

type ToolOutcome = {
  ok: boolean;
  denied?: boolean;
  asked?: boolean;
  exitCode?: number | null;
  summary?: string;
  result: Record<string, unknown>;
};

async function invokeProvider({
  provider,
  model,
  sessionMessages,
  projectPath,
  mode,
  onDelta,
  signal,
}: {
  provider: providers;
  model: string;
  sessionMessages: MessageType;
  projectPath: string;
  mode: PermissionMode;
  onDelta: (delta: string) => void;
  signal?: AbortSignal;
}): Promise<MultiProvidersResponse> {
  const systemPrompt = getAgentLoopPrompt(projectPath, mode);
  let response: MultiProvidersResponse | null;

  if (provider === "gemini") {
    response = await multiProvider({
      provider,
      model,
      contents: sessionMessages.gemini,
      config: {
        systemInstruction: systemPrompt,
        tools: GEMINI_TOOLS,
      },
      onDelta,
      signal,
    });
  } else if (provider === "openai") {
    response = await multiProvider({
      provider,
      model,
      input: [{ role: "system", content: systemPrompt }, ...sessionMessages.openai],
      tools: OPENAI_TOOLS,
      onDelta,
      signal,
    });
  } else {
    response = await multiProvider({
      provider,
      model,
      input: [{ role: "system", content: systemPrompt }, ...sessionMessages.openrouter],
      tools: OPENAI_TOOLS,
      onDelta,
      signal,
    });
  }

  if (!response) throw new Error("Unable to get response from llm provider");
  return response;
}

async function requestModelWithFallback({
  provider,
  primaryModel,
  fallbackModels,
  sessionMessages,
  projectPath,
  mode,
  emit,
  signal,
}: {
  provider: providers;
  primaryModel: string;
  fallbackModels?: string[];
  sessionMessages: MessageType;
  projectPath: string;
  mode: PermissionMode;
  emit: (event: AgentEvent) => void;
  signal?: AbortSignal;
}): Promise<{ data: MultiProvidersResponse; model: string }> {
  const fallbacks =
    provider === "openrouter"
      ? (fallbackModels ?? [])
          .filter((model, index, list) => model && model !== primaryModel && list.indexOf(model) === index)
          .slice(0, MAX_FALLBACK_MODELS)
      : [];

  const candidates = [primaryModel, ...fallbacks];
  let lastError: unknown;

  for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
    const candidate = candidates[candidateIndex]!;
    const attempts = candidateIndex === 0 ? MAX_RETRIES : 2;

    if (candidateIndex > 0) {
      emit({ type: "status", message: `Primary model unavailable — trying fallback ${candidate}…` });
    }

    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (signal?.aborted) throw new CancelledError();

      let emittedDelta = false;
      const onDelta = (delta: string) => {
        emittedDelta = true;
        emit({ type: "assistant_delta", text: delta });
      };

      try {
        const data = await invokeProvider({
          provider,
          model: candidate,
          sessionMessages,
          projectPath,
          mode,
          onDelta,
          signal,
        });
        return { data, model: candidate };
      } catch (error) {
        if (error instanceof CancelledError || signal?.aborted) throw new CancelledError();
        lastError = error;

        const retryable = isRetryableProviderError(error);
        const canRetry = retryable && !emittedDelta && attempt < attempts;

        if (canRetry) {
          const retryAfter = getRetryAfterMs(error);
          const delay =
            retryAfter ?? Math.min(8000, 700 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250));
          emit({
            type: "status",
            message: `Provider busy (${shortError(error)}) — retrying in ${(delay / 1000).toFixed(1)}s…`,
          });
          await wait(delay, signal);
          continue;
        }

        // Once text has streamed we cannot safely replay the turn.
        if (emittedDelta) throw error;

        const status = getErrorStatus(error);
        if (status === 401 || status === 403) throw error;

        break;
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(String(lastError ?? "Unable to get response from llm provider"));
}

async function executeToolCall(
  call: ToolCall,
  context: {
    ask: (question: string) => Promise<string>;
    projectPath: string;
    signal?: AbortSignal;
    mode: PermissionMode;
    config: ProjectConfig;
    emit: (event: AgentEvent) => void;
  }
): Promise<ToolOutcome> {
  const { name, args } = call;
  const { ask, projectPath, signal, mode, config, emit } = context;

  try {
    if (name === "BASH") {
      const command = typeof args.command === "string" ? args.command.trim() : "";
      const purpose = typeof args.purpose === "string" ? args.purpose : "";

      if (!command) {
        return { ok: false, summary: "missing command", result: { ok: false, error: "command is required." } };
      }

      const decision = decideToolCall({ mode, name, args, projectPath, config });

      if (decision.action === "deny") {
        return {
          ok: false,
          denied: true,
          summary: "blocked",
          result: {
            ok: false,
            denied: true,
            error: decision.reason ?? "Command blocked by the current permission mode.",
          },
        };
      }

      let asked = false;

      if (decision.action === "ask") {
        asked = true;
        const note = decision.reason ? `\n\n${decision.reason}` : "";
        const question = `\n\nAGENT wants to run a bash command${note} \n\n - purpose: ${purpose} \n - command: ${command} \n\n Y/N ??`;
        const answer = await ask(question);

        if (!answer || !answer.trim()) {
          throw new CancelledError("Tool cancelled");
        }

        const normalized = answer.trim().toLowerCase();
        const approved =
          normalized === "y" ||
          normalized === "yes" ||
          normalized === "a" ||
          normalized === "always";

        if (!approved) {
          const reason =
            "User denied the bash command. Avoid rerunning it; ask the user or try another approach.";
          return {
            ok: false,
            denied: true,
            asked,
            summary: "denied",
            result: { ok: false, denied: true, error: reason },
          };
        }

        if (normalized === "a" || normalized === "always") {
          saveBashAllow(projectPath, command);
        }
      }

      const bashResult = await bash({ command, projectPath, signal });
      const payload = truncateResult(bashResult);
      const duration =
        bashResult.durationMs >= 1000 ? ` · ${(bashResult.durationMs / 1000).toFixed(1)}s` : "";
      const summary = bashResult.timedOut
        ? "timed out"
        : bashResult.aborted
          ? "cancelled"
          : `exit ${bashResult.exitCode ?? "?"}${duration}`;

      return {
        ok: bashResult.ok,
        asked,
        exitCode: bashResult.exitCode,
        summary,
        result: payload,
      };
    }

    const decision = decideToolCall({ mode, name, args, projectPath, config });
    if (decision.action === "deny") {
      return {
        ok: false,
        denied: true,
        summary: "blocked",
        result: {
          ok: false,
          denied: true,
          error: decision.reason ?? "Tool blocked by the current permission mode.",
        },
      };
    }

    if (name === "UPDATE_PLAN") {
      const steps = normalizePlanSteps(args.steps);
      const summary = typeof args.summary === "string" ? args.summary.trim() : "";

      if (steps.length === 0) {
        return {
          ok: false,
          summary: "no steps",
          result: { ok: false, error: "steps must contain at least one { text, status } entry." },
        };
      }

      emit({ type: "plan", summary, steps });
      const done = steps.filter((step) => step.status === "done").length;

      return {
        ok: true,
        summary: `${done}/${steps.length} done`,
        result: { ok: true, summary, steps },
      };
    }

    if (name === "ASK_QUESTION") {
      const questions = Array.isArray(args.questions)
        ? args.questions.map((question) => String(question)).filter(Boolean)
        : [];

      const question = `\n\nkindly answer these questions\n\n${questions
        .map((item, index) => `${index + 1}. ${item}`)
        .join("\n")}\n\n`;

      const answer = await ask(question);
      if (!answer || !answer.trim()) throw new CancelledError("Question cancelled");

      return {
        ok: true,
        summary: "answered",
        result: { ok: true, answer },
      };
    }

    if (name === "CREATE_PLAN") {
      const summary = typeof args.summary === "string" ? args.summary : "";
      const plan = Array.isArray(args.plan) ? args.plan.map((step) => String(step)) : [];
      const steps: PlanStep[] = plan
        .map((text) => text.trim())
        .filter(Boolean)
        .map((text) => ({ text, status: "pending" as const }));

      emit({ type: "plan", summary, steps });

      const question = `\n\nkindly approve the plan or let us know the issues with the plan\n\n - summary: ${summary}\n\n - actionable points:\n${plan
        .map((step, index) => `${index + 1}. ${step}`)
        .join("\n")}\n\n`;

      const answer = await ask(question);
      if (!answer || !answer.trim()) throw new CancelledError("Plan cancelled");

      return {
        ok: true,
        summary: "reviewed",
        result: { ok: true, summary, steps, plan, user_response: answer },
      };
    }

    const implementation = TOOL_IMPLEMENTATIONS[name];
    if (!implementation) {
      return {
        ok: false,
        summary: "unknown tool",
        result: { ok: false, error: `Unknown tool: ${String(name)}` },
      };
    }

    // Always use the real workspace path instead of trusting model-supplied paths.
    const rawResult = await implementation({ ...args, projectPath });

    const result: Record<string, unknown> =
      rawResult && typeof rawResult === "object"
        ? (rawResult as Record<string, unknown>)
        : { ok: true, result: rawResult };

    const ok = result.ok !== false;
    let summary: string | undefined;

    if (!ok && typeof result.error === "string") {
      summary = result.error.slice(0, 100);
    } else if (name === "READ" && typeof result.totalLines === "number") {
      const showing = typeof result.limit === "number" ? Math.min(result.totalLines, result.limit) : result.totalLines;
      summary = `${showing} of ${result.totalLines} line${result.totalLines === 1 ? "" : "s"}`;
    } else if (name === "WRITE" && typeof result.bytes === "number") {
      summary = `${result.bytes} bytes written`;
    } else if (name === "EDIT" && typeof result.replacements === "number") {
      summary = `${result.replacements} replacement${result.replacements === 1 ? "" : "s"}`;
    } else if ((name === "GLOB" || name === "GREP") && typeof result.count === "number") {
      summary = `${result.count} match${result.count === 1 ? "" : "es"}`;
    } else if (name === "LS" && typeof result.count === "number") {
      summary = `${result.count} entr${result.count === 1 ? "y" : "ies"}`;
    }

    return { ok, summary, result };
  } catch (error) {
    if (error instanceof CancelledError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      summary: message.slice(0, 100),
      result: { ok: false, error: message },
    };
  }
}

async function runAgentLoop(
  input: string,
  sessionId: string,
  userSpecifiedProvider: providers,
  projectPath: string,
  options: AgentOptions
) {
  const ask = options.ask ?? askQuestion;
  const emit = options.onEvent ?? consoleRenderer();
  const signal = options.signal;
  const model = options.model ?? DEFAULT_MODELS[userSpecifiedProvider];
  const mode = resolvePermissionMode(projectPath, options.permissionMode);
  const config = loadProjectConfig(projectPath);
  const maxSteps = resolveMaxSteps(options, projectPath);
  const fallbackModels = options.fallbackModels ?? config.fallbackModels;

  try {
    let steps = 0;
    let totalTokens = 0;
    let firstTurn = true;

    emit({ type: "mode", mode });
    sessionManager.touchSession(sessionId, { provider: userSpecifiedProvider, model });

    const initialMessages = sessionManager.getSessionMsg(sessionId);

    if (initialMessages[userSpecifiedProvider].length >= MAX_SESSION_MESSAGES) {
      emit({ type: "status", message: "summarizing the conversation..." });
      try {
        const compacted = await compactMessages(initialMessages, userSpecifiedProvider, model);
        sessionManager.setSessionMsg(sessionId, compacted);
      } catch (error) {
        if (error instanceof CancelledError || signal?.aborted) throw new CancelledError();
        emit({
          type: "status",
          message: "Could not summarize conversation; keeping the most recent messages.",
        });
        sessionManager.setSessionMsg(sessionId, trimSessionMessages(initialMessages, 12));
      }
    }

    while (true) {
      if (signal?.aborted) throw new CancelledError();
      steps++;

      if (steps > maxSteps) {
        const answer = await ask(
          `Agent has used ${maxSteps} steps without finishing. Continue? (y/n) `
        );
        if (signal?.aborted) throw new CancelledError();

        if (answer.trim().toLowerCase().startsWith("y")) {
          steps = 0;
        } else {
          throw new CancelledError("MAX_STEPS reached.");
        }
      }

      const sessionMessages = sessionManager.getSessionMsg(sessionId);

      if (firstTurn) {
        sessionMessages.gemini.push({
          role: "user",
          parts: [{ text: input }],
        });
        sessionMessages.openai.push({
          role: "user",
          content: input,
        });
        sessionMessages.openrouter.push({
          role: "user",
          content: input,
        });
        sessionManager.autoTitle(sessionId, input);
        firstTurn = false;
      }

      let dataFromMultiProvider: MultiProvidersResponse;
      try {
        const result = await requestModelWithFallback({
          provider: userSpecifiedProvider,
          primaryModel: model,
          fallbackModels,
          sessionMessages,
          projectPath,
          mode,
          emit,
          signal,
        });
        dataFromMultiProvider = result.data;
      } catch (error) {
        if (error instanceof CancelledError || signal?.aborted) throw new CancelledError();
        const message = error instanceof Error ? error.message : String(error);
        emit({ type: "error", message: `API ERROR: ${message}` });
        throw new Error("API ERROR");
      }

      const textResponseAccumulated = dataFromMultiProvider.streamingText ?? "";
      const thoughtSignature = dataFromMultiProvider.thoughtSignature;

      totalTokens += dataFromMultiProvider.totalToken ?? 0;
      emit({ type: "tokens", tokens: totalTokens });

      const rawCalls =
        dataFromMultiProvider.toolCalls && dataFromMultiProvider.toolCalls.length > 0
          ? dataFromMultiProvider.toolCalls
          : dataFromMultiProvider.toolToCall
            ? [dataFromMultiProvider.toolToCall]
            : [];

      const calls: ToolCall[] = rawCalls
        .filter((call): call is FunctionCall & { name: ToolNames } => Boolean(call.name))
        .map((call, index) => ({
          name: call.name,
          args: (call.args ?? {}) as Record<string, unknown>,
          id: call.id ?? `call_${Date.now()}_${index}`,
        }));

      if (calls.length > 0) {
        // Close any streamed text before tool cards appear in the TUI.
        if (textResponseAccumulated.trim()) {
          emit({ type: "assistant_done", text: textResponseAccumulated });
        }

        const checkpoint = {
          gemini: sessionMessages.gemini.length,
          openai: sessionMessages.openai.length,
          openrouter: sessionMessages.openrouter.length,
        };

        // Store assistant tool calls natively for every provider so switching works.
        sessionMessages.gemini.push({
          role: "model",
          parts: [
            ...(textResponseAccumulated.trim()
              ? [{ text: textResponseAccumulated }]
              : []),
            ...calls.map((call, index) => ({
              functionCall: { name: call.name, id: call.id, args: call.args },
              ...(index === 0 && thoughtSignature ? { thoughtSignature } : {}),
            })),
          ],
        });
        if (textResponseAccumulated.trim()) {
          sessionMessages.openai.push({
            role: "assistant",
            content: textResponseAccumulated,
          });
        }
        sessionMessages.openai.push(
          ...calls.map((call) => ({
            type: "function_call" as const,
            call_id: call.id,
            name: call.name,
            arguments: JSON.stringify(call.args),
          }))
        );
        sessionMessages.openrouter.push({
          role: "assistant",
          content: textResponseAccumulated || null,
          tool_calls: calls.map((call) => ({
            id: call.id,
            type: "function" as const,
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          })),
        });

        const results: Array<{ call: ToolCall; outcome: ToolOutcome }> = [];
        let cancelledDuringTools = false;

        for (const call of calls) {
          if (cancelledDuringTools || signal?.aborted) {
            cancelledDuringTools = true;
            results.push({
              call,
              outcome: {
                ok: false,
                summary: "cancelled",
                result: { ok: false, error: "Turn cancelled." },
              },
            });
            continue;
          }

          emit({ type: "tool", name: call.name, args: call.args, id: call.id });
          const startedAt = Date.now();
          let outcome: ToolOutcome;

          try {
            outcome = await span({ kind: "TOOL", name: call.name }, () =>
              executeToolCall(call, { ask, projectPath, signal, mode, config, emit })
            )();
          } catch (error) {
            if (error instanceof CancelledError) {
              cancelledDuringTools = true;
              outcome = {
                ok: false,
                summary: "cancelled",
                result: { ok: false, error: "Turn cancelled." },
              };
            } else {
              const message = error instanceof Error ? error.message : String(error);
              outcome = {
                ok: false,
                summary: message.slice(0, 100),
                result: { ok: false, error: message },
              };
            }
          }

          const durationMs = Date.now() - startedAt;
          auditToolCall({
            projectPath,
            tool: call.name,
            decision: outcome.denied
              ? outcome.summary === "blocked"
                ? "deny"
                : "denied"
              : outcome.asked
                ? "approved"
                : "allow",
            args: call.args,
            ok: outcome.ok,
            durationMs,
            exitCode: outcome.exitCode,
            summary: outcome.summary,
          });
          emit({
            type: "tool_done",
            name: call.name,
            id: call.id,
            ok: outcome.ok,
            denied: outcome.denied,
            exitCode: outcome.exitCode,
            durationMs,
            summary: outcome.summary,
          });
          results.push({ call, outcome });

          if (signal?.aborted) cancelledDuringTools = true;
        }

        // Always append a matching tool result for every tool call (keeps history valid).
        // Gemini expects all function responses for a model turn in one user turn.
        sessionMessages.gemini.push({
          role: "user",
          parts: results.map(({ call, outcome }) => ({
            functionResponse: { name: call.name, response: outcome.result },
          })),
        });
        for (const { call, outcome } of results) {
          const payload = outcome.result;
          sessionMessages.openai.push({
            type: "function_call_output",
            call_id: call.id,
            output: JSON.stringify(payload),
          });
          sessionMessages.openrouter.push({
            role: "tool",
            tool_call_id: call.id,
            content: JSON.stringify(payload),
          });
        }

        if (cancelledDuringTools || signal?.aborted) {
          // Roll back the in-flight tool step so every provider stays on a complete turn.
          sessionMessages.gemini.splice(checkpoint.gemini);
          sessionMessages.openai.splice(checkpoint.openai);
          sessionMessages.openrouter.splice(checkpoint.openrouter);
          throw new CancelledError("cancelled");
        }

        sessionManager.setSessionMsg(sessionId, sessionMessages);
        continue;
      }

      emit({ type: "assistant_done", text: textResponseAccumulated });

      if (textResponseAccumulated) {
        sessionMessages.gemini.push({
          role: "model",
          parts: [{ text: textResponseAccumulated }],
        });
        sessionMessages.openai.push({
          role: "assistant",
          content: textResponseAccumulated,
        });
        sessionMessages.openrouter.push({
          role: "assistant",
          content: textResponseAccumulated,
        });
      }

      sessionManager.setSessionMsg(sessionId, sessionMessages);
      break;
    }

    sessionManager.storeAllMessages();
    return { success: true };
  } catch (error) {
    if (error instanceof CancelledError || signal?.aborted) {
      emit({ type: "cancelled" });
      sessionManager.storeAllMessages();
      return { success: false, cancelled: true };
    }

    const message = error instanceof Error ? error.message : String(error);
    emit({ type: "error", message });
    sessionManager.storeAllMessages();
    return { success: false };
  }
}
