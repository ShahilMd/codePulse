import { agentLoop } from "../../backend/src/agent-loop";
import { audioManager, voicePreflight } from "../../backend/src/manager/audio.manager";
import { projectRoot } from "../../backend/src/utils/tool.utils";
import type { ModelChoice, PermissionMode } from "../../backend/src/types";
import type { PendingAsk } from "./types";

export { projectRoot };

/** One-line summary of a tool call, shown next to the tool line. */
export function describeToolArgs(args: Record<string, unknown>): string {
  const typed = args as {
    command?: unknown;
    path?: unknown;
    pattern?: unknown;
    questions?: unknown[];
    summary?: unknown;
    fact?: unknown;
    include?: unknown;
  };

  let candidate =
    typed.command ?? typed.path ?? typed.pattern ?? typed.questions?.[0] ?? typed.summary ?? typed.fact;

  if (typed.pattern && typed.path) candidate = `${typed.pattern} in ${typed.path}`;
  if (typed.pattern && typed.include) candidate = `${typed.pattern} (${typed.include})`;

  const text = typeof candidate === "string" ? candidate.replace(/\s+/g, " ") : "";

  return text.length > 90 ? `${text.slice(0, 90)}…` : text;
}

/** BASH approvals and the "continue?" prompt are yes/no, everything else is free text. */
export function isApprovalQuestion(question: string): boolean {
  return /y\/n/i.test(question);
}

/** Pull the purpose / command out of the BASH approval prompt for a nicer modal. */
export function approvalDetails(question: string): { purpose?: string; command?: string } {
  const purpose = /-\s*purpose:\s*(.+)/i.exec(question)?.[1]?.trim();

  const command =
    /-\s*command:\s*([\s\S]*?)\s*\n\s*\n\s*y\/n/i.exec(question)?.[1]?.trim() ??
    /-\s*command:\s*([\s\S]+)/i.exec(question)?.[1]?.trim();

  return { purpose, command };
}

/** Runs one agent turn, feeding events into the chat state and questions into the UI. */
export async function runTurn(options: {
  text: string;
  sessionId: string;
  choice: ModelChoice;
  dispatch: (action: { type: "event"; event: import("../../backend/src/types").AgentEvent }) => void;
  ask: (question: string) => Promise<string>;
  signal?: AbortSignal;
  fallbackModels?: string[];
  permissionMode?: PermissionMode;
}): Promise<{ success: boolean; cancelled?: boolean }> {
  const { text, sessionId, choice, dispatch, ask, signal, fallbackModels, permissionMode } =
    options;

  return agentLoop(text, sessionId, choice.provider, projectRoot, {
    model: choice.id,
    ask,
    signal,
    fallbackModels,
    permissionMode,
    onEvent: (event) => dispatch({ type: "event", event }),
  });
}

async function sttServerUp(timeoutMs = 1500): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    // the handler only implements POST, so any response (even 501) proves it is up
    await fetch("http://localhost:8000/", { signal: controller.signal });
    clearTimeout(timer);
    return true;
  } catch {
    return false;
  }
}

/** Everything /voice needs before it touches the microphone. */
export async function dictationProblems(): Promise<string[]> {
  const problems = [...voicePreflight().problems];

  if (!(await sttServerUp())) {
    problems.push(
      "Transcription server is not running on localhost:8000.\n" +
        "    Start it with:\n" +
        "      cd audio-to-speech && .venv/bin/python server.py\n" +
        "    (one-time setup: python3 -m venv .venv && .venv/bin/pip install -r requirements.txt)"
    );
  }

  return problems;
}

export function startDictation(): void {
  audioManager.startRecording();
}

export async function stopDictation(): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  try {
    const transcript = (await audioManager.stopRecording())?.trim() ?? "";
    const failure = audioManager.getLastError();

    if (!transcript) {
      return { ok: false, error: failure ?? "No speech captured — nothing to send." };
    }

    return { ok: true, text: transcript };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** So the ask bridge can be created once and reused by every turn. */
export function makeAsk(setPending: (ask: PendingAsk | null) => void): (question: string) => Promise<string> {
  return (question) =>
    new Promise<string>((resolve) => {
      setPending({
        question,
        answer: (value) => {
          setPending(null);
          resolve(value);
        },
      });
    });
}
