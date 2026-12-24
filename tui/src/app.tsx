import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useKeyboard } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { sessionManager } from "../../backend/src/manager/session.manager";
import {
  isPermissionMode,
  loadCustomCommands,
  loadProjectContext,
  renderCustomCommand,
  resolvePermissionMode,
  type CustomCommand,
} from "../../backend/src/config";
import { loadPermissions } from "../../backend/src/utils/permissions";
import { initTelemetry, shutdownTelemetry } from "../../backend/src/telemetry";
import type {
  AgentEvent,
  MessageType,
  ModelChoice,
  PermissionMode,
} from "../../backend/src/types";
import { timeAgo } from "./format";
import { historyToEntries } from "./history";
import { directProviderModels, loadFreeModels, type ModelCatalog } from "./models";
import { HELP_LINES, SPINNER, c } from "./theme";
import {
  describeToolArgs,
  dictationProblems,
  makeAsk,
  projectRoot,
  runTurn,
  startDictation,
  stopDictation,
} from "./agent";
import { Picker, type Choice } from "./components/Picker";
import { Chat } from "./components/Chat";
import { Logo } from "./components/Logo";
import {
  AskOverlay,
  CommandPalette,
  HelpOverlay,
  VoiceOverlay,
} from "./components/overlays";
import type { ChatAction, ChatState, NoteTone, OverlayState, Screen } from "./types";

const uid = (): string => crypto.randomUUID();

/** Turns agent events (and local commands) into the transcript shown on screen. */
function reduce(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "clear":
      return { ...state, entries: [], plan: null };

    case "reset":
      return { ...state, entries: [], tokens: null, plan: null };

    case "user":
      return { ...state, entries: [...state.entries, { id: uid(), kind: "user", text: action.text }] };

    case "note":
      return {
        ...state,
        entries: [...state.entries, { id: uid(), kind: "note", text: action.text, tone: action.tone }],
      };

    case "history":
      return { ...state, entries: action.entries };

    case "mode":
      return { ...state, mode: action.mode };

    case "event": {
      const event = action.event;
      const entries = state.entries.slice();
      const last = entries[entries.length - 1];

      switch (event.type) {
        case "assistant_delta":
          if (last?.kind === "assistant" && last.open) {
            entries[entries.length - 1] = { ...last, text: last.text + event.text };
          } else {
            entries.push({ id: uid(), kind: "assistant", text: event.text, open: true });
          }
          break;

        case "assistant_done":
          if (last?.kind === "assistant" && last.open) {
            entries[entries.length - 1] = { ...last, text: event.text || last.text, open: false };
          } else if (event.text.trim()) {
            entries.push({ id: uid(), kind: "assistant", text: event.text, open: false });
          }
          break;

        case "tool":
          entries.push({
            id: uid(),
            kind: "tool",
            callId: event.id,
            name: event.name,
            detail: describeToolArgs(event.args),
            state: "running",
          });
          break;

        case "tool_done": {
          const state = event.denied ? "denied" : event.ok ? "ok" : "error";
          const metaParts: string[] = [];
          if (event.summary) metaParts.push(event.summary);
          else if (event.exitCode != null) metaParts.push(`exit ${event.exitCode}`);
          if (event.durationMs != null && event.durationMs >= 1000) {
            metaParts.push(`${(event.durationMs / 1000).toFixed(1)}s`);
          }
          const meta = metaParts.join(" · ");

          for (let i = entries.length - 1; i >= 0; i--) {
            const entry = entries[i];
            if (
              entry?.kind === "tool" &&
              entry.state === "running" &&
              (!event.id || entry.callId === event.id)
            ) {
              entries[i] = { ...entry, state, meta: meta || entry.meta };
              break;
            }
          }
          break;
        }

        case "status":
          entries.push({ id: uid(), kind: "note", text: event.message, tone: "muted" });
          break;

        case "cancelled":
          entries.push({ id: uid(), kind: "note", text: "Turn cancelled.", tone: "warn" });
          break;

        case "error":
          entries.push({ id: uid(), kind: "note", text: event.message, tone: "error" });
          break;

        case "plan":
          return {
            ...state,
            plan: { summary: event.summary, steps: event.steps },
          };

        case "mode":
          return { ...state, mode: event.mode };

        case "tokens":
          return { ...state, entries, tokens: event.tokens };
      }

      return { ...state, entries };
    }
  }
}

function cleanPreview(raw: string): string {
  const text = raw
    .replace(/<\/?USER_QUERY>/g, " ")
    // RTL/bidi text makes some terminals scramble a single-line picker row
    .replace(/[\u0590-\u08FF\u200E\u200F\u202A-\u202E\u2066-\u2069\uFB50-\uFDFF\uFE70-\uFEFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return text.length > 42 ? `${text.slice(0, 41)}…` : text;
}

/** First user prompt in a saved session — shown as the session's title in the picker. */
function sessionPreview(stored: MessageType | undefined): string | undefined {
  if (!stored) return undefined;

  for (const turn of stored.openrouter ?? []) {
    if (turn.role === "user") {
      const text = cleanPreview(turn.content);
      if (text) return text;
    }
  }

  for (const turn of stored.openai ?? []) {
    if (!("role" in turn) || turn.role !== "user" || !("content" in turn)) continue;
    const text = cleanPreview(turn.content);
    if (text) return text;
  }

  for (const turn of stored.gemini ?? []) {
    if (turn.role !== "user") continue;

    const raw = turn.parts
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join(" ");
    const text = cleanPreview(raw);
    if (text) return text;
  }

  return undefined;
}

function BootScreen({ message }: { message?: string }) {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    if (message) return;

    const timer = setInterval(() => setFrame((current) => (current + 1) % SPINNER.length), 90);
    return () => clearInterval(timer);
  }, [message]);

  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
      alignItems="center"
      justifyContent="center"
      gap={1}
      padding={1}
      backgroundColor={c.bg}
    >
      <Logo tagline={false} />

      {message ? (
        <box width="70%" maxWidth={80} marginTop={1}>
          <text fg={c.yellow} wrapMode="word" width="100%">
            {message}
          </text>
        </box>
      ) : (
        <box flexDirection="row" gap={1} alignItems="center" marginTop={1}>
          <text fg={c.primary}>{SPINNER[frame]}</text>
          <text fg={c.muted}>Loading free models from OpenRouter…</text>
        </box>
      )}

      <text fg={c.faint}>{`workspace ${projectRoot}`}</text>
    </box>
  );
}

export function App({ onExit }: { onExit: () => void }) {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [screen, setScreen] = useState<Screen>("models");
  const [enteredChat, setEnteredChat] = useState(false);
  const [choice, setChoice] = useState<ModelChoice | null>(null);
  const [sessionId, setSessionId] = useState(() => uid());
  const [chat, dispatch] = useReducer(reduce, {
    entries: [],
    tokens: null,
    plan: null,
    mode: "ask",
  } satisfies ChatState);
  const [customCommands, setCustomCommands] = useState<CustomCommand[]>([]);
  const [busy, setBusy] = useState(false);
  const [overlay, setOverlay] = useState<OverlayState>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let alive = true;

    loadFreeModels().then((catalog) => {
      if (alive) setCatalog(catalog);
    });

    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    setCustomCommands(loadCustomCommands(projectRoot));
    const mode: PermissionMode = resolvePermissionMode(projectRoot);
    dispatch({ type: "mode", mode });
  }, []);

  const ask = useMemo(
    () => makeAsk((pending) => setOverlay(pending ? { type: "ask", ask: pending } : null)),
    [],
  );

  const note = useCallback((text: string, tone: NoteTone = "muted") => {
    dispatch({ type: "note", text, tone });
  }, []);

  const send = useCallback(
    async (text: string) => {
      if (!choice) return;

      dispatch({ type: "user", text });
      setBusy(true);

      const controller = new AbortController();
      abortRef.current = controller;

      const fallbackModels =
        choice.provider === "openrouter" && catalog
          ? catalog.models
              .filter((model) => model.provider === "openrouter" && model.id !== choice.id)
              .map((model) => model.id)
          : undefined;

      try {
        const result = await runTurn({
          text,
          sessionId,
          choice,
          dispatch,
          ask,
          signal: controller.signal,
          fallbackModels,
          permissionMode: chat.mode,
        });
        if (!result.success && !result.cancelled) {
          note("That turn failed — try rephrasing or /models to switch.", "error");
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setBusy(false);
      }
    },
    [ask, catalog, chat.mode, choice, note, sessionId],
  );

  const finishDictation = useCallback(async () => {
    setOverlay(null);
    const result = await stopDictation();

    if (!result.ok) {
      note(`Dictation failed: ${result.error}`, "error");
      return;
    }

    note(`You (dictated): ${result.text}`, "muted");
    await send(result.text);
  }, [note, send]);

  const startDictationFlow = useCallback(async () => {
    const problems = await dictationProblems();

    if (problems.length > 0) {
      note("/voice needs a couple of things first:", "error");
      for (const problem of problems) note(`  • ${problem}`, "error");
      return;
    }

    startDictation();
    setOverlay({ type: "voice", stop: () => void finishDictation() });
  }, [finishDictation, note]);

  const exit = useCallback(() => onExit(), [onExit]);

  const handleCommand = useCallback(
    async (input: string): Promise<boolean> => {
      const trimmed = input.trim();
      const head = trimmed.split(/\s+/)[0] ?? trimmed;
      const rest = trimmed.slice(head.length).trim();
      const command = head.toLowerCase();

      // Project-defined slash commands from .codepulse/commands/*.md
      const custom = customCommands.find((item) => `/${item.name}` === command);
      if (custom) {
        void send(renderCustomCommand(custom, rest));
        return true;
      }

      switch (command) {
        case "/quit":
        case "/exit":
        case "/q":
          exit();
          return true;

        case "/help":
        case "/?":
          setOverlay({ type: "help" });
          return true;

        case "/model":
          note(
            choice ? `active model: ${choice.id} (${choice.provider})` : "no model selected yet",
            "muted",
          );
          return true;

        case "/models":
          setScreen("models");
          return true;

        case "/sessions":
          setScreen("sessions");
          return true;

        case "/new":
          setSessionId(uid());
          dispatch({ type: "reset" });
          return true;

        case "/rename": {
          if (!rest) {
            note("Usage: /rename <title>", "warn");
            return true;
          }
          sessionManager.renameSession(sessionId, rest);
          sessionManager.storeAllMessages();
          note(`Renamed session to “${rest.slice(0, 60)}”.`, "good");
          return true;
        }

        case "/delete": {
          const answer = await ask(
            `Delete this session (${sessionId.slice(0, 8)}) permanently? (y/n) `
          );
          if (!answer || !answer.trim().toLowerCase().startsWith("y")) {
            note("Delete cancelled.", "muted");
            return true;
          }
          sessionManager.deleteSession(sessionId);
          sessionManager.storeAllMessages();
          setSessionId(uid());
          dispatch({ type: "reset" });
          note("Session deleted.", "good");
          return true;
        }

        case "/export": {
          try {
            const relative = sessionManager.exportSessionToFile(
              sessionId,
              projectRoot,
              rest || undefined,
            );
            note(`Exported session to ${relative}`, "good");
          } catch (error) {
            note(
              `Export failed: ${error instanceof Error ? error.message : String(error)}`,
              "error",
            );
          }
          return true;
        }

        case "/mode": {
          const next = rest.toLowerCase();
          if (!next) {
            note(
              `Permission mode: ${chat.mode}. Usage: /mode ask|auto|readonly|plan`,
              "muted",
            );
            return true;
          }
          if (!isPermissionMode(next)) {
            note("Unknown mode. Use one of: ask, auto, readonly, plan", "warn");
            return true;
          }
          dispatch({ type: "mode", mode: next });
          note(`Permission mode set to ${next}.`, "good");
          return true;
        }

        case "/plan": {
          dispatch({ type: "mode", mode: "plan" });
          note(
            "Permission mode set to plan (inspect-only). Approve the plan, then /mode ask to execute it.",
            "good",
          );
          return true;
        }

        case "/permissions": {
          const permissions = loadPermissions(projectRoot);
          note(
            `Mode: ${chat.mode} · saved bash commands: ${permissions.bash.length} · audit: .codepulse/audit.jsonl`,
            "muted",
          );
          if (permissions.bash.length > 0) {
            note(permissions.bash.map((item) => `  • ${item}`).join("\n"), "muted");
          }
          return true;
        }

        case "/context": {
          const files = loadProjectContext(projectRoot);
          if (files.length === 0) {
            note(
              "No project context files found (AGENTS.md, CLAUDE.md, .codepulse/context.md).",
              "muted",
            );
          } else {
            note(
              `Context: ${files
                .map((file) => `${file.file} (${file.content.length} chars${file.truncated ? ", truncated" : ""})`)
                .join(" · ")}`,
              "muted",
            );
          }
          return true;
        }

        case "/clear":
          sessionManager.setSessionMsg(sessionId, { gemini: [], openai: [], openrouter: [] });
          sessionManager.storeAllMessages();
          dispatch({ type: "clear" });
          note("Cleared this session's history.", "good");
          return true;

        case "/voice":
          void startDictationFlow();
          return true;

        default:
          note(`Unknown command ${trimmed} — try /help`, "warn");
          return true;
      }
    },
    [ask, chat.mode, choice, customCommands, exit, note, send, sessionId, startDictationFlow],
  );

  const onSubmit = useCallback(
    (raw: string) => {
      const input = raw.trim();
      if (!input || busy) return;

      if (input.startsWith("/")) {
        void handleCommand(input);
        return;
      }

      void send(input);
    },
    [busy, handleCommand, send],
  );

  // ctrl+c quits; ctrl+p opens the command palette; esc cancels an in-flight turn
  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") {
      key.preventDefault();
      exit();
      return;
    }

    if (key.name === "escape" && busy && overlay === null) {
      key.preventDefault();
      abortRef.current?.abort();
      return;
    }

    if (key.ctrl && key.name === "p" && screen === "chat" && overlay === null && !busy) {
      key.preventDefault();
      setOverlay({ type: "commands" });
    }
  });

  const modelChoices: Choice<ModelChoice>[] = useMemo(() => {
    const list: Choice<ModelChoice>[] = [];

    if (process.env.OPEN_ROUTER_API_KEY && catalog) {
      list.push(
        ...catalog.models.map((model) => ({
          value: model,
          label: model.label,
          hint: model.hint,
          group: "OpenRouter · free models",
        })),
      );
    }

    list.push(
      ...directProviderModels().map((model) => ({
        value: model,
        label: model.label,
        hint: model.hint,
        group: "Direct providers",
      })),
    );

    return list;
  }, [catalog]);

  const palette = useMemo<Array<[string, string]>>(
    () => [
      ...HELP_LINES,
      ...customCommands.map(
        (item) => [`/${item.name}`, item.description] as [string, string],
      ),
    ],
    [customCommands],
  );

  if (!catalog) return <BootScreen />;

  if (screen === "models") {
    if (modelChoices.length === 0) {
      return (
        <BootScreen message="No providers available. Put OPEN_ROUTER_API_KEY (or OPENAI_API_KEY / GEMINI_API_KEY) in backend/.env" />
      );
    }

    return (
      <Picker
        key="model-picker"
        title="Select a model"
        choices={modelChoices}
        onPick={(model) => {
          const wasInChat = enteredChat;

          setChoice(model);
          setEnteredChat(true);
          setScreen("chat");

          // on first launch go straight to the fresh home screen; when switching
          // models mid-chat, leave a small confirmation in the transcript
          if (wasInChat) note(`Switched to ${model.id}`, "good");
        }}
        onCancel={() => {
          if (enteredChat) setScreen("chat");
          else exit();
        }}
      />
    );
  }

  if (screen === "sessions") {
    const messages = sessionManager.getMessages();

    const sessionChoices: Choice<string>[] = [
      { value: "__new__", label: "New session", hint: "start fresh", group: "Actions" },
      ...sessionManager.listSessions().map((session) => {
        const stored = messages[session.id] as MessageType | undefined;
        const preview = session.title ?? sessionPreview(stored);
        const turns = session.turns;
        const hint = [
          session.updatedAt > 0 ? timeAgo(session.updatedAt) : undefined,
          `${turns} turn${turns === 1 ? "" : "s"}`,
          session.provider,
        ]
          .filter(Boolean)
          .join(" · ");

        return {
          value: session.id,
          label: preview ?? session.id.slice(0, 8),
          hint,
          group: "Saved sessions",
        };
      }),
    ];

    return (
      <Picker
        key="session-picker"
        title="Select a session"
        choices={sessionChoices}
        onPick={(id) => {
          const fresh = id === "__new__";

          if (fresh) {
            setSessionId(uid());
            dispatch({ type: "reset" });
          } else {
            setSessionId(id);
            const entries = historyToEntries(sessionManager.getSessionMsg(id));
            dispatch({ type: "history", entries });
            note(
              `Resumed session ${id.slice(0, 8)} · ${entries.length} item${entries.length === 1 ? "" : "s"}`,
              "good",
            );
          }

          setEnteredChat(true);
          setScreen("chat");
        }}
        onCancel={() => setScreen(enteredChat && choice ? "chat" : "models")}
      />
    );
  }

  return (
    <box width="100%" height="100%">
      <Chat
        entries={chat.entries}
        tokens={chat.tokens}
        plan={chat.plan}
        mode={chat.mode}
        busy={busy}
        choice={choice!}
        sessionId={sessionId}
        workspace={projectRoot}
        enabled={!busy && overlay === null}
        onSubmit={onSubmit}
      />

      {overlay?.type === "help" ? (
        <HelpOverlay lines={palette} onClose={() => setOverlay(null)} />
      ) : null}
      {overlay?.type === "ask" ? <AskOverlay ask={overlay.ask} /> : null}
      {overlay?.type === "voice" ? <VoiceOverlay stop={overlay.stop} /> : null}
      {overlay?.type === "commands" ? (
        <CommandPalette
          commands={palette}
          onPick={(command) => {
            setOverlay(null);
            void handleCommand(command);
          }}
          onClose={() => setOverlay(null)}
        />
      ) : null}
    </box>
  );
}

export async function runTui() {
  await initTelemetry();

  const renderer = await createCliRenderer({ exitOnCtrlC: false });
  const root = createRoot(renderer);

  let destroyed = false;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    renderer.destroy();
  };

  root.render(<App onExit={destroy} />);

  try {
    await renderer.closed;
  } finally {
    try {
      sessionManager.storeAllMessages();
    } catch {
      // nothing to save
    }

    await shutdownTelemetry();

    process.exit(0);
  }
}
