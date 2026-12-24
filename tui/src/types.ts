import type { AgentEvent, PermissionMode, PlanState } from "../../backend/src/types";

export type Screen = "models" | "sessions" | "chat";

export type NoteTone = "muted" | "error" | "good" | "warn";

export type ChatEntry =
  | { id: string; kind: "user"; text: string }
  | { id: string; kind: "assistant"; text: string; open: boolean }
  | {
      id: string;
      kind: "tool";
      callId?: string;
      name: string;
      detail: string;
      meta?: string;
      state: "running" | "ok" | "denied" | "error";
    }
  | { id: string; kind: "note"; text: string; tone: NoteTone };

export type ChatState = {
  entries: ChatEntry[];
  tokens: number | null;
  plan: PlanState | null;
  mode: PermissionMode;
};

export type ChatAction =
  | { type: "event"; event: AgentEvent }
  | { type: "user"; text: string }
  | { type: "note"; text: string; tone: NoteTone }
  | { type: "history"; entries: ChatEntry[] }
  | { type: "mode"; mode: PermissionMode }
  | { type: "clear" }
  | { type: "reset" };

/** A question the agent is waiting on — rendered as a modal until it is answered. */
export type PendingAsk = {
  question: string;
  answer: (value: string) => void;
};

export type OverlayState =
  | { type: "help" }
  | { type: "ask"; ask: PendingAsk }
  | { type: "voice"; stop: () => void }
  | { type: "commands" }
  | null;
