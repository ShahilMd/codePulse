import type { ChatEntry } from "./types";
import type { MessageType } from "../../backend/src/types";
import { describeToolArgs } from "./agent";
import { truncate } from "./format";

const uid = (): string => crypto.randomUUID();

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseResult(raw: string): { ok: boolean; denied: boolean; meta?: string } {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const denied = Boolean(parsed.denied);
    const ok = parsed.ok !== false;

    if (!ok) {
      if (denied) return { ok, denied, meta: "denied" };
      const error =
        typeof parsed.error === "string"
          ? parsed.error
          : typeof parsed.stderr === "string"
            ? parsed.stderr.split("\n")[0]
            : "";
      return { ok, denied, meta: error ? truncate(error, 48) : "failed" };
    }

    if (typeof parsed.exitCode === "number") {
      return { ok, denied, meta: `exit ${parsed.exitCode}` };
    }

    return { ok, denied };
  } catch {
    return { ok: true, denied: false };
  }
}

function summaryNote(text: string): ChatEntry {
  return {
    id: uid(),
    kind: "note",
    text: `Earlier context: ${truncate(text.replace(/\s+/g, " ").trim(), 300)}`,
    tone: "muted",
  };
}

/**
 * Rebuild a readable transcript from saved native history so resuming a session
 * actually shows what happened. Prefers OpenRouter (fullest tool-call record),
 * then OpenAI Responses, then Gemini.
 */
export function historyToEntries(stored: MessageType): ChatEntry[] {
  const entries: ChatEntry[] = [];

  if (stored.openrouter.length > 0) {
    const pending = new Map<string, number>();

    for (const turn of stored.openrouter) {
      if (turn.role === "user") {
        const text = turn.content.trim();
        if (!text) continue;
        if (text.startsWith("Earlier conversation summary:")) {
          entries.push(summaryNote(text));
        } else {
          entries.push({ id: uid(), kind: "user", text });
        }
        continue;
      }

      if (turn.role === "assistant") {
        if (turn.content?.trim()) {
          entries.push({ id: uid(), kind: "assistant", text: turn.content, open: false });
        }

        for (const call of turn.tool_calls ?? []) {
          const args = parseArgs(call.function.arguments);
          pending.set(call.id, entries.length);
          entries.push({
            id: uid(),
            kind: "tool",
            callId: call.id,
            name: call.function.name,
            detail: describeToolArgs(args),
            state: "ok",
          });
        }
        continue;
      }

      if (turn.role === "tool") {
        const index = pending.get(turn.tool_call_id);
        if (index == null) continue;
        pending.delete(turn.tool_call_id);

        const outcome = parseResult(turn.content);
        const existing = entries[index];
        if (existing?.kind === "tool") {
          entries[index] = {
            ...existing,
            state: outcome.denied ? "denied" : outcome.ok ? "ok" : "error",
            meta: outcome.meta ?? existing.meta,
          };
        }
      }
    }

    return entries;
  }

  if (stored.openai.length > 0) {
    const pending = new Map<string, number>();

    for (const turn of stored.openai) {
      if ("type" in turn && turn.type === "function_call") {
        pending.set(turn.call_id, entries.length);
        entries.push({
          id: uid(),
          kind: "tool",
          callId: turn.call_id,
          name: turn.name,
          detail: describeToolArgs(parseArgs(turn.arguments)),
          state: "ok",
        });
        continue;
      }

      if ("type" in turn && turn.type === "function_call_output") {
        const index = pending.get(turn.call_id);
        if (index == null) continue;
        pending.delete(turn.call_id);

        const outcome = parseResult(turn.output);
        const existing = entries[index];
        if (existing?.kind === "tool") {
          entries[index] = {
            ...existing,
            state: outcome.denied ? "denied" : outcome.ok ? "ok" : "error",
            meta: outcome.meta ?? existing.meta,
          };
        }
        continue;
      }

      const content = "content" in turn ? turn.content.trim() : "";
      if (!content) continue;

      if ("role" in turn && turn.role === "user") {
        if (content.startsWith("Earlier conversation summary:")) {
          entries.push(summaryNote(content));
        } else {
          entries.push({ id: uid(), kind: "user", text: content });
        }
      } else if ("role" in turn && turn.role === "assistant") {
        entries.push({ id: uid(), kind: "assistant", text: content, open: false });
      } else if (content.startsWith("Earlier conversation summary:")) {
        entries.push(summaryNote(content));
      }
    }

    return entries;
  }

  for (const turn of stored.gemini) {
    for (const part of turn.parts) {
      if (typeof part.text === "string" && part.text.trim()) {
        const text = part.text.trim();
        if (text.startsWith("Earlier conversation summary:")) {
          entries.push(summaryNote(text));
        } else if (turn.role === "user") {
          entries.push({ id: uid(), kind: "user", text });
        } else {
          entries.push({ id: uid(), kind: "assistant", text, open: false });
        }
        continue;
      }

      if ("functionCall" in part && part.functionCall) {
        const args = (part.functionCall.args ?? {}) as Record<string, unknown>;
        entries.push({
          id: uid(),
          kind: "tool",
          callId: part.functionCall.id,
          name: part.functionCall.name ?? "TOOL",
          detail: describeToolArgs(args),
          state: "ok",
        });
      }
    }
  }

  return entries;
}
