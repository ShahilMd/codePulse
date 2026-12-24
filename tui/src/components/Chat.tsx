import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { useRenderer, useTerminalDimensions } from "@opentui/react";
import { SyntaxStyle, type InputRenderable } from "@opentui/core";
import type {
  ModelChoice,
  PermissionMode,
  PlanState,
} from "../../../backend/src/types";
import { SPINNER, c } from "../theme";
import { truncate, truncateStart } from "../format";
import type { ChatEntry, NoteTone } from "../types";
import { Logo } from "./Logo";

type Props = {
  entries: ChatEntry[];
  tokens: number | null;
  plan: PlanState | null;
  mode: PermissionMode;
  busy: boolean;
  choice: ModelChoice;
  sessionId: string;
  workspace: string;
  /** false while a modal owns the keyboard */
  enabled: boolean;
  onSubmit: (text: string) => void;
};

const NOTE_STYLE: Record<NoteTone, { icon: string; color: string }> = {
  muted: { icon: "•", color: c.muted },
  error: { icon: "✗", color: c.red },
  good: { icon: "✓", color: c.green },
  warn: { icon: "▲", color: c.yellow },
};

/** Markdown + code-block token colours for assistant replies. */
const MARKDOWN_STYLES = {
  default: { fg: c.text },
  conceal: { fg: c.border },
  "markup.heading": { fg: c.primary, bold: true },
  "markup.strong": { fg: c.text, bold: true },
  "markup.bold": { fg: c.text, bold: true },
  "markup.italic": { fg: c.text, italic: true },
  "markup.link": { fg: c.secondary, underline: true },
  "markup.raw": { fg: c.green },
  "markup.list": { fg: c.primary },
  "markup.quote": { fg: c.muted, italic: true },
  "markup.strikethrough": { fg: c.dim, strikethrough: true },
  keyword: { fg: c.accent },
  string: { fg: c.green },
  comment: { fg: c.dim, italic: true },
  number: { fg: c.primaryDeep },
  function: { fg: c.secondary },
  type: { fg: c.yellow },
  operator: { fg: c.cyan },
  punctuation: { fg: c.muted },
  property: { fg: c.secondary },
  variable: { fg: c.text },
  constant: { fg: c.primaryDeep },
};

function useSpinner(active: boolean): string {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    if (!active) {
      setFrame(0);
      return;
    }

    const timer = setInterval(() => setFrame((current) => (current + 1) % SPINNER.length), 90);
    return () => clearInterval(timer);
  }, [active]);

  return SPINNER[frame] ?? SPINNER[0]!;
}

function formatTokens(tokens: number): string {
  return tokens.toLocaleString("en-US");
}

function shortPath(full: string): string {
  const home = process.env.HOME;
  return home && full.startsWith(home) ? `~${full.slice(home.length)}` : full;
}

function UserEntry({ text }: { text: string }) {
  return (
    <box
      flexDirection="column"
      width="100%"
      border={["left"]}
      borderStyle="heavy"
      borderColor={c.primary}
      backgroundColor={c.panel}
      paddingLeft={1}
      paddingRight={1}
    >
      <text width="100%" wrapMode="word" fg={c.text}>
        {text}
      </text>
    </box>
  );
}

function AssistantEntry({
  text,
  open,
  syntaxStyle,
}: {
  text: string;
  open: boolean;
  syntaxStyle: SyntaxStyle;
}) {
  const spinner = useSpinner(open);

  return (
    <box flexDirection="column" width="100%" gap={0}>
      <box flexDirection="row" gap={1} alignItems="center" height={1}>
        <text fg={c.primary}>✦</text>
        <text fg={c.muted}>
          <b>CodePulse</b>
        </text>
        {open ? <text fg={c.primaryDeep}>{spinner}</text> : null}
      </box>

      <box flexDirection="column" width="100%" paddingLeft={2}>
        <markdown
          content={text}
          syntaxStyle={syntaxStyle}
          fg={c.text}
          bg={c.bg}
          streaming={open}
          width="100%"
        />
      </box>
    </box>
  );
}

function ToolEntry({ entry }: { entry: Extract<ChatEntry, { kind: "tool" }> }) {
  const running = entry.state === "running";
  const cancelled = entry.state === "error" && entry.meta === "cancelled";
  const spinner = useSpinner(running);

  const color = running
    ? c.primaryDeep
    : entry.state === "ok"
      ? c.green
      : entry.state === "denied" || cancelled
        ? c.yellow
        : c.red;
  const glyph = running
    ? spinner
    : entry.state === "ok"
      ? "✓"
      : entry.state === "denied" || cancelled
        ? "⊘"
        : "✗";
  const label = running
    ? "running"
    : entry.state === "ok"
      ? "done"
      : cancelled
        ? "cancelled"
        : entry.state === "denied"
          ? "denied"
          : "failed";
  const meta = cancelled ? undefined : entry.meta;

  return (
    <box
      flexDirection="column"
      width="100%"
      border={["left"]}
      borderStyle="heavy"
      borderColor={color}
      backgroundColor={c.panel}
      paddingLeft={1}
      paddingRight={1}
    >
      <text width="100%" wrapMode="word">
        <span fg={color}>{glyph} </span>
        <b fg={c.text}>{entry.name}</b>
        {entry.detail ? <span fg={c.dim}>{`  ${entry.detail}`}</span> : null}
        {meta ? <span fg={c.dim}>{`  ${truncate(meta, 48)}`}</span> : null}
        <span fg={color}>{`  ${label}`}</span>
      </text>
    </box>
  );
}

function NoteEntry({ text, tone }: { text: string; tone: NoteTone }) {
  const style = NOTE_STYLE[tone];

  return (
    <box flexDirection="row" width="100%" gap={1}>
      <text fg={style.color}>{style.icon}</text>
      <text width="100%" wrapMode="word" fg={style.color}>
        {text}
      </text>
    </box>
  );
}

function PromptBox({
  busy,
  choice,
  enabled,
  inputRef,
  onSubmit,
  width,
  innerWidth,
}: {
  busy: boolean;
  choice: ModelChoice;
  enabled: boolean;
  inputRef: RefObject<InputRenderable | null>;
  onSubmit: (text: string) => void;
  width: number;
  innerWidth: number;
}) {
  const spinner = useSpinner(busy);

  useEffect(() => {
    if (enabled) inputRef.current?.focus();
  }, [enabled, inputRef]);

  const hint = busy
    ? innerWidth >= 44
      ? "working… · esc to cancel"
      : "working…"
    : innerWidth >= 68
      ? "enter send · /help commands"
      : innerWidth >= 38
        ? "enter send"
        : "";
  const modelMax = innerWidth - (hint ? hint.length + 1 : 0) - 12;
  const model = modelMax >= 8 ? truncate(choice.id, modelMax) : null;

  return (
    <box
      width={width}
      flexDirection="column"
      border
      borderStyle="rounded"
      borderColor={busy ? c.primaryDeep : c.border}
      backgroundColor={c.panel}
      paddingX={1}
    >
      <box flexDirection="row" alignItems="center" gap={1} height={1}>
        <text fg={busy ? c.primaryDeep : c.primary}>{busy ? spinner : "❯"}</text>
        <input
          ref={inputRef}
          flexGrow={1}
          focused={enabled}
          placeholder={busy ? "CodePulse is working…" : "Ask CodePulse anything…"}
          backgroundColor={c.panel}
          focusedBackgroundColor={c.panel}
          textColor={c.text}
          focusedTextColor={c.text}
          placeholderColor={c.faint}
          onSubmit={(value) => {
            onSubmit(value);
            if (inputRef.current) inputRef.current.value = "";
          }}
        />
      </box>

      <box flexDirection="row" justifyContent="space-between" alignItems="center" height={1}>
        <box flexDirection="row" gap={1} alignItems="center">
          <text bg={c.primary} fg={c.bg} wrapMode="none">
            {" CodePulse "}
          </text>
          {model ? (
            <text fg={c.secondary} wrapMode="none">
              {model}
            </text>
          ) : null}
        </box>
        {hint ? (
          <text fg={c.faint} wrapMode="none">
            {hint}
          </text>
        ) : null}
      </box>
    </box>
  );
}

const MODE_COLOR: Record<PermissionMode, string> = {
  ask: c.muted,
  auto: c.green,
  readonly: c.yellow,
  plan: c.accent,
};

const PLAN_GLYPH = {
  done: { glyph: "✓", color: c.green },
  in_progress: { glyph: "▸", color: c.primary },
  pending: { glyph: "○", color: c.faint },
} as const;

/** Compact, always-visible task plan emitted by CREATE_PLAN / UPDATE_PLAN. */
function PlanPanel({ plan, width }: { plan: PlanState; width: number }) {
  const done = plan.steps.filter((step) => step.status === "done").length;
  const visibleRows = 6;
  const visible = plan.steps.slice(0, visibleRows);
  const hidden = plan.steps.length - visible.length;
  const summaryMax = Math.max(12, width - 28);
  const stepMax = Math.max(16, width - 12);

  return (
    <box width="100%" paddingX={2} paddingTop={1}>
      <box
        width="100%"
        flexDirection="column"
        border={["left"]}
        borderStyle="heavy"
        borderColor={c.accent}
        backgroundColor={c.panel}
        paddingX={1}
      >
        <box flexDirection="row" gap={1} alignItems="center" height={1}>
          <text fg={c.accent} wrapMode="none">
            ◆ <b>Plan</b>
          </text>
          {plan.summary ? (
            <text fg={c.muted} wrapMode="none">
              {truncate(plan.summary, summaryMax)}
            </text>
          ) : null}
          <text fg={c.dim} wrapMode="none">
            {`${done}/${plan.steps.length}`}
          </text>
        </box>

        {visible.map((step, index) => {
          const style = PLAN_GLYPH[step.status];
          return (
            <box key={index} flexDirection="row" gap={1} height={1}>
              <text fg={style.color} wrapMode="none">
                {style.glyph}
              </text>
              <text
                fg={step.status === "done" ? c.muted : step.status === "in_progress" ? c.text : c.dim}
                wrapMode="none"
              >
                {truncate(step.text, stepMax)}
              </text>
            </box>
          );
        })}

        {hidden > 0 ? (
          <text fg={c.faint} wrapMode="none">
            {`+${hidden} more step${hidden === 1 ? "" : "s"}`}
          </text>
        ) : null}
      </box>
    </box>
  );
}

export function Chat({
  entries,
  tokens,
  plan,
  mode,
  busy,
  choice,
  sessionId,
  workspace,
  enabled,
  onSubmit,
}: Props) {
  const renderer = useRenderer();
  const inputRef = useRef<InputRenderable>(null);
  const { width } = useTerminalDimensions();

  const syntaxStyle = useMemo(
    () => SyntaxStyle.fromStyles(MARKDOWN_STYLES, renderer.nativeScene),
    [renderer],
  );

  useEffect(() => {
    return () => syntaxStyle.destroy();
  }, [syntaxStyle]);

  const home = entries.length === 0;
  const promptWidth = home
    ? Math.min(86, Math.max(24, width - 4))
    : Math.max(24, width - 4);
  const promptInner = promptWidth - 4;

  const prompt = (
    <PromptBox
      busy={busy}
      choice={choice}
      enabled={enabled}
      inputRef={inputRef}
      onSubmit={onSubmit}
      width={promptWidth}
      innerWidth={promptInner}
    />
  );

  const compactFooter = width < 84;
  const compactHeader = width < 72;
  const tokensText = tokens != null ? `${formatTokens(tokens)} tokens` : null;
  const showTokens = tokensText != null && !compactHeader;
  const modelMax = Math.max(
    10,
    width - 6 - 22 - (mode.length + 3) - (showTokens ? tokensText.length + 3 : 0),
  );

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c.bg}>
      {/* top bar */}
      <box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        height={1}
        paddingX={2}
        backgroundColor={c.bg}
      >
        <box flexDirection="row" gap={1} alignItems="center">
          <text fg={c.primary} wrapMode="none">
            <b>◆ CodePulse</b>
          </text>
          <text fg={c.faint}>/</text>
          <text fg={c.dim} wrapMode="none">
            {sessionId.slice(0, 8)}
          </text>
          <text fg={c.faint}>·</text>
          <text fg={MODE_COLOR[mode]} wrapMode="none">
            {mode}
          </text>
        </box>

        <box flexDirection="row" gap={1} alignItems="center">
          {showTokens ? (
            <text fg={c.dim} wrapMode="none">
              {tokensText}
            </text>
          ) : null}
          {showTokens ? <text fg={c.faint}>·</text> : null}
          <text fg={c.secondary} wrapMode="none">
            {truncate(choice.id, modelMax)}
          </text>
        </box>
      </box>

      {home ? (
        /* home screen — centred logo + prompt, like OpenCode */
        <box
          flexGrow={1}
          flexShrink={1}
          width="100%"
          flexDirection="column"
          alignItems="center"
          justifyContent="center"
          gap={1}
          paddingX={2}
        >
          <box marginBottom={1}>
            <Logo />
          </box>

          <box marginTop={1}>{prompt}</box>

          {width >= 66 ? (
            <box flexDirection="row" gap={2} marginTop={1} alignItems="center">
              <text wrapMode="none">
                <span fg={c.muted}>ctrl+p</span>
                <span fg={c.faint}> commands</span>
              </text>
              <text fg={c.faint}>·</text>
              <text wrapMode="none">
                <span fg={c.muted}>/sessions</span>
                <span fg={c.faint}> resume</span>
              </text>
              <text fg={c.faint}>·</text>
              <text wrapMode="none">
                <span fg={c.muted}>/voice</span>
                <span fg={c.faint}> dictate</span>
              </text>
            </box>
          ) : null}
        </box>
      ) : (
        <>
          {plan && plan.steps.length > 0 ? <PlanPanel plan={plan} width={width} /> : null}

          <scrollbox
            flexGrow={1}
            flexShrink={1}
            scrollY
            stickyScroll
            stickyStart="bottom"
            backgroundColor={c.bg}
            style={{
              rootOptions: { backgroundColor: c.bg },
              wrapperOptions: { backgroundColor: c.bg },
              viewportOptions: { backgroundColor: c.bg },
              contentOptions: { backgroundColor: c.bg },
              scrollbarOptions: {
                visible: false,
                showArrows: false,
              },
            }}
          >
            <box
              flexDirection="column"
              width="100%"
              gap={1}
              paddingX={2}
              paddingTop={1}
              paddingBottom={1}
            >
              {entries.map((entry) => {
                switch (entry.kind) {
                  case "user":
                    return <UserEntry key={entry.id} text={entry.text} />;
                  case "assistant":
                    return (
                      <AssistantEntry
                        key={entry.id}
                        text={entry.text}
                        open={entry.open}
                        syntaxStyle={syntaxStyle}
                      />
                    );
                  case "tool":
                    return <ToolEntry key={entry.id} entry={entry} />;
                  case "note":
                    return <NoteEntry key={entry.id} text={entry.text} tone={entry.tone} />;
                }
              })}
            </box>
          </scrollbox>

          <box width="100%" paddingX={2} paddingBottom={1} alignItems="center">
            {prompt}
          </box>
        </>
      )}

      {/* footer bar */}
      <box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        height={1}
        paddingX={2}
        backgroundColor={c.bg}
      >
        <text fg={c.faint} wrapMode="none">
          {truncateStart(
            shortPath(workspace),
            Math.max(8, width - 4 - (compactFooter ? 27 : 44) - 2),
          )}
        </text>
        <box flexDirection="row" gap={1} alignItems="center">
          {compactFooter ? (
            <>
              <text fg={c.dim} wrapMode="none">
                ctrl+p
              </text>
              <text fg={c.faint}>menu</text>
              <text fg={c.faint}>·</text>
              <text fg={c.dim} wrapMode="none">
                ctrl+c
              </text>
              <text fg={c.faint}>quit</text>
            </>
          ) : (
            <>
              <text fg={c.dim} wrapMode="none">
                ctrl+p
              </text>
              <text fg={c.faint}>commands</text>
              <text fg={c.faint}>·</text>
              <text fg={c.dim} wrapMode="none">
                /models
              </text>
              <text fg={c.faint}>model</text>
              <text fg={c.faint}>·</text>
              <text fg={c.dim} wrapMode="none">
                ctrl+c
              </text>
              <text fg={c.faint}>quit</text>
            </>
          )}
        </box>
      </box>
    </box>
  );
}
