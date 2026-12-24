import type { Messages, MessageType, SessionMeta } from "../types";
import fs from "fs";
import path from "path";
import { MESSAGES_PATH, SESSIONS_PATH } from "../utils/tool.utils";
import { exportsDir } from "../config";
import { resolveWorkspacePath } from "../utils/file.utils";

type StoredSessions = Record<string, SessionMeta>;

type SessionSummary = SessionMeta & { turns: number };

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

/** First meaningful line of a prompt, used as the session title. */
export function deriveSessionTitle(input: string): string {
  const cleaned = input
    .replace(/<\/?USER_QUERY>/gi, " ")
    .replace(/[\u0590-\u08FF\u200E\u200F\u202A-\u202E\u2066-\u2069\uFB50-\uFDFF\uFE70-\uFEFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "Untitled session";
  return cleaned.length > 60 ? `${cleaned.slice(0, 59)}…` : cleaned;
}

function maxTurns(messages: MessageType): number {
  return Math.max(
    messages.gemini?.length ?? 0,
    messages.openai?.length ?? 0,
    messages.openrouter?.length ?? 0,
  );
}

function toolArgs(args: unknown): string {
  try {
    const text = typeof args === "string" ? args : JSON.stringify(args ?? {});
    return text.length > 400 ? `${text.slice(0, 400)}…` : text;
  } catch {
    return "";
  }
}

class SessionManager {
  private static instance: SessionManager;
  private messages: Messages;
  private meta: StoredSessions;

  constructor() {
    this.messages = this.getStoredMessages();
    this.meta = readJson<StoredSessions>(SESSIONS_PATH) ?? {};
  }

  static getInstance(): SessionManager {
    if (!SessionManager.instance) SessionManager.instance = new SessionManager();
    return SessionManager.instance;
  }

  getStoredMessages(): Messages {
    return readJson<Messages>(MESSAGES_PATH) ?? {};
  }

  getAllMessages() {
    return this.messages;
  }

  storeAllMessages() {
    fs.writeFileSync(MESSAGES_PATH, JSON.stringify(this.messages));
    fs.writeFileSync(SESSIONS_PATH, JSON.stringify(this.meta, null, 2));
  }

  getSessionMsg(sessionId: string): MessageType {
    const stored = this.messages[sessionId];

    // older message dumps predate the openrouter history
    return {
      gemini: stored?.gemini ?? [],
      openai: stored?.openai ?? [],
      openrouter: stored?.openrouter ?? [],
    };
  }

  getMessages() {
    return this.messages;
  }

  setSessionMsg(key: string, sessionMsgs: MessageType) {
    this.messages[key] = sessionMsgs;
    this.ensureMeta(key);
  }

  getSessionIds(): string[] {
    return Object.keys(this.messages);
  }

  getMeta(sessionId: string): SessionMeta | undefined {
    return this.meta[sessionId];
  }

  private ensureMeta(sessionId: string): SessionMeta {
    const existing = this.meta[sessionId];
    if (existing) return existing;

    const now = Date.now();
    const created: SessionMeta = { id: sessionId, createdAt: now, updatedAt: now };
    this.meta[sessionId] = created;
    return created;
  }

  /** Record activity/model details for a session. */
  touchSession(
    sessionId: string,
    patch: Partial<Pick<SessionMeta, "provider" | "model" | "title" | "turns">> = {},
  ): void {
    const meta = this.ensureMeta(sessionId);
    if (patch.provider) meta.provider = patch.provider;
    if (patch.model) meta.model = patch.model;
    if (patch.title) meta.title = patch.title;
    if (patch.turns != null) meta.turns = patch.turns;
    meta.updatedAt = Date.now();
  }

  /** Give an untitled session a title derived from its first prompt. */
  autoTitle(sessionId: string, input: string): void {
    const meta = this.ensureMeta(sessionId);
    if (meta.title) return;
    meta.title = deriveSessionTitle(input);
    meta.updatedAt = Date.now();
  }

  renameSession(sessionId: string, title: string): void {
    const cleaned = title.trim().slice(0, 80);
    if (!cleaned) return;

    const meta = this.ensureMeta(sessionId);
    meta.title = cleaned;
    meta.updatedAt = Date.now();
  }

  deleteSession(sessionId: string): boolean {
    const existed = Boolean(this.messages[sessionId] || this.meta[sessionId]);
    delete this.messages[sessionId];
    delete this.meta[sessionId];
    return existed;
  }

  /**
   * Sessions sorted by most recent activity, with turn counts. Legacy sessions
   * saved before metadata existed are not stamped with "now" — they simply
   * sort last until their next turn touches them.
   */
  listSessions(): SessionSummary[] {
    const ids = new Set([...Object.keys(this.messages), ...Object.keys(this.meta)]);

    return [...ids]
      .map((id) => {
        const meta = this.meta[id];
        return {
          id,
          createdAt: meta?.createdAt ?? 0,
          updatedAt: meta?.updatedAt ?? 0,
          ...(meta?.title ? { title: meta.title } : {}),
          ...(meta?.provider ? { provider: meta.provider } : {}),
          ...(meta?.model ? { model: meta.model } : {}),
          turns: maxTurns(this.getSessionMsg(id)),
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Render a session as a self-contained markdown transcript. */
  exportSession(sessionId: string): string {
    const messages = this.getSessionMsg(sessionId);
    const meta = this.getMeta(sessionId);
    const lines: string[] = [];

    lines.push(`# ${meta?.title ?? sessionId}`);
    lines.push("");
    lines.push(`- Session: \`${sessionId}\``);
    if (meta?.provider) lines.push(`- Provider: ${meta.provider}`);
    if (meta?.model) lines.push(`- Model: \`${meta.model}\``);
    lines.push(`- Updated: ${new Date(meta?.updatedAt ?? Date.now()).toISOString()}`);
    lines.push("");
    lines.push("---");
    lines.push("");

    if (messages.openrouter.length > 0) {
      for (const turn of messages.openrouter) {
        if (turn.role === "user") {
          lines.push(`## User`, "", turn.content, "");
          continue;
        }

        if (turn.role === "assistant") {
          if (turn.content?.trim()) lines.push(`## CodePulse`, "", turn.content, "");

          for (const call of turn.tool_calls ?? []) {
            lines.push(`> tool \`${call.function.name}\` ${toolArgs(call.function.arguments)}`, "");
          }
          continue;
        }

        const output = turn.content.length > 800 ? `${turn.content.slice(0, 800)}…` : turn.content;
        lines.push(`<details><summary>tool result</summary>`, "", "```json", output, "```", "", "</details>", "");
      }

      return lines.join("\n");
    }

    if (messages.openai.length > 0) {
      for (const turn of messages.openai) {
        if ("type" in turn && turn.type === "function_call") {
          lines.push(`> tool \`${turn.name}\` ${toolArgs(turn.arguments)}`, "");
          continue;
        }

        if ("type" in turn && turn.type === "function_call_output") {
          const output =
            turn.output.length > 800 ? `${turn.output.slice(0, 800)}…` : turn.output;
          lines.push(`<details><summary>tool result</summary>`, "", "```json", output, "```", "", "</details>", "");
          continue;
        }

        const content = "content" in turn ? turn.content : "";
        if (!content?.trim()) continue;

        const heading = turn.role === "user" ? "User" : turn.role === "assistant" ? "CodePulse" : "System";
        lines.push(`## ${heading}`, "", content, "");
      }

      return lines.join("\n");
    }

    for (const turn of messages.gemini) {
      const heading = turn.role === "user" ? "User" : "CodePulse";

      for (const part of turn.parts) {
        if (typeof part.text === "string" && part.text.trim()) {
          lines.push(`## ${heading}`, "", part.text, "");
          continue;
        }

        if ("functionCall" in part && part.functionCall) {
          lines.push(`> tool \`${part.functionCall.name}\` ${toolArgs(part.functionCall.args)}`, "");
        }

        if ("functionResponse" in part && part.functionResponse) {
          lines.push(`<details><summary>tool result</summary>`, "", "```json", toolArgs(part.functionResponse.response), "```", "", "</details>", "");
        }
      }
    }

    return lines.join("\n");
  }

  /**
   * Write a session export inside the workspace. `target` is workspace-relative;
   * the default lands in `.codepulse/exports/<session>.md`.
   */
  exportSessionToFile(sessionId: string, projectPath: string, target?: string): string {
    const requested = target?.trim() || path.join(exportsDir(projectPath), `${sessionId}.md`);
    const resolved = resolveWorkspacePath(projectPath, requested);

    if (!resolved.ok) throw new Error(resolved.error ?? "Export path is outside the workspace.");

    fs.mkdirSync(path.dirname(resolved.absolute), { recursive: true });
    fs.writeFileSync(resolved.absolute, this.exportSession(sessionId), "utf8");

    return resolved.relative;
  }
}

export const sessionManager = SessionManager.getInstance();
