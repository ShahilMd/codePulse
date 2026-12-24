import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { HELP_LINES, SPINNER, c } from "../theme";
import { isPrintableKey } from "../keys";
import { approvalDetails, isApprovalQuestion } from "../agent";
import { dialogWidth, truncate } from "../format";
import type { PendingAsk } from "../types";

/** Shared modal shell: dimmed backdrop + centred rounded card with a titled header and footer. */
function Modal({
  title,
  hint,
  fraction = 0.64,
  footer,
  children,
}: {
  title: string;
  hint?: string;
  fraction?: number;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { width } = useTerminalDimensions();
  const cardWidth = dialogWidth(width, fraction);
  const innerWidth = cardWidth - 6; // border + paddingX

  return (
    <box
      position="absolute"
      top={0}
      left={0}
      width="100%"
      height="100%"
      zIndex={20}
      flexDirection="column"
      alignItems="center"
      justifyContent="center"
      backgroundColor={c.bg}
      padding={1}
    >
      <box
        width={cardWidth}
        flexDirection="column"
        border
        borderStyle="rounded"
        borderColor={c.border}
        backgroundColor={c.panel}
      >
        <box
          flexDirection="row"
          justifyContent="space-between"
          alignItems="center"
          paddingX={2}
          height={1}
        >
          <text wrapMode="none">
            <span fg={c.primary}>◆ </span>
            <b fg={c.text}>{truncate(title, Math.max(8, innerWidth - 20))}</b>
          </text>
          {hint ? (
            <text wrapMode="none" fg={c.dim}>
              {hint}
            </text>
          ) : null}
        </box>

        <box height={1} border={["bottom"]} borderColor={c.borderSoft} />

        <box flexDirection="column" paddingX={2} paddingY={1} gap={1}>
          {children}
        </box>

        {footer ? (
          <>
            <box height={1} border={["top"]} borderColor={c.borderSoft} />
            <box
              flexDirection="row"
              alignItems="center"
              paddingX={2}
              height={1}
            >
              {footer}
            </box>
          </>
        ) : null}
      </box>
    </box>
  );
}

/** `key label · key label` pair used in footers. */
function Hint({ keys, label }: { keys: string; label: string }) {
  return (
    <box flexDirection="row" gap={1} alignItems="center">
      <text fg={c.muted} wrapMode="none">
        {keys}
      </text>
      <text fg={c.faint} wrapMode="none">
        {label}
      </text>
    </box>
  );
}

function Dot() {
  return <text fg={c.border}>·</text>;
}

export function HelpOverlay({
  onClose,
  lines = HELP_LINES,
}: {
  onClose: () => void;
  lines?: Array<[command: string, description: string]>;
}) {
  const { width } = useTerminalDimensions();
  const innerWidth = dialogWidth(width, 0.68) - 6;
  const commandWidth = 12;
  const descriptionMax = Math.max(8, innerWidth - commandWidth - 1);

  useKeyboard((key) => {
    if (
      key.name === "escape" ||
      key.name === "return" ||
      key.name === "enter" ||
      key.name === "q"
    ) {
      key.preventDefault();
      onClose();
    }
  });

  return (
    <Modal
      title="Commands"
      hint="esc to close"
      fraction={0.68}
      footer={
        <box flexDirection="row" gap={1} alignItems="center">
          <Hint keys="esc" label="close" />
          <Dot />
          <Hint keys="ctrl+p" label="command palette" />
        </box>
      }
    >
      <box flexDirection="column" width="100%">
        {lines.map(([command, description]) => (
          <box
            key={command}
            flexDirection="row"
            alignItems="center"
            width="100%"
            height={1}
            gap={1}
          >
            <box width={commandWidth} flexShrink={0}>
              <text wrapMode="none" fg={c.primary}>
                {truncate(command, commandWidth)}
              </text>
            </box>
            <text wrapMode="none" fg={c.muted}>
              {truncate(description, descriptionMax)}
            </text>
          </box>
        ))}
      </box>
    </Modal>
  );
}

/** The agent is blocked on a question: yes/no approval, or a free-text answer. */
export function AskOverlay({ ask }: { ask: PendingAsk }) {
  const confirm = isApprovalQuestion(ask.question);
  const { purpose, command } = approvalDetails(ask.question);
  const isCommandApproval = confirm && Boolean(command);
  const [selected, setSelected] = useState(0);

  useEffect(() => {
    setSelected(0);
  }, [ask.question]);

  const options = !confirm
    ? []
    : isCommandApproval
      ? [
          { label: "Yes, run it", keyHint: "y", value: "y" },
          { label: "Always allow (save for this project)", keyHint: "a", value: "a" },
          { label: "No, deny it", keyHint: "n", value: "n" },
        ]
      : [
          { label: "Yes, continue", keyHint: "y", value: "y" },
          { label: "No, stop", keyHint: "n", value: "n" },
        ];

  useKeyboard((key) => {
    if (key.ctrl || key.meta) return;

    if (key.name === "escape") {
      key.preventDefault();
      ask.answer("");
      return;
    }

    if (!confirm) return;

    if (key.name === "y") {
      key.preventDefault();
      ask.answer("y");
      return;
    }

    if (key.name === "a" && isCommandApproval) {
      key.preventDefault();
      ask.answer("a");
      return;
    }

    if (key.name === "n") {
      key.preventDefault();
      ask.answer("n");
      return;
    }

    if (key.name === "up") {
      key.preventDefault();
      setSelected((current) => (current - 1 + options.length) % options.length);
      return;
    }

    if (key.name === "down") {
      key.preventDefault();
      setSelected((current) => (current + 1) % options.length);
      return;
    }

    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      ask.answer(options[selected]?.value ?? "n");
    }
  });

  if (confirm) {
    return (
      <Modal
        title={isCommandApproval ? "Run a command?" : "Continue?"}
        hint="esc to cancel"
        fraction={0.64}
        footer={
          <box flexDirection="row" gap={1} alignItems="center">
            <Hint keys="↑↓" label="choose" />
            <Dot />
            <Hint keys="enter" label="confirm" />
            <Dot />
            <Hint keys={isCommandApproval ? "y/a/n" : "y/n"} label="shortcut" />
          </box>
        }
      >
        {purpose ? (
          <text width="100%" wrapMode="word">
            <span fg={c.dim}>purpose  </span>
            <span fg={c.muted}>{purpose}</span>
          </text>
        ) : null}

        {command ? (
          <box
            width="100%"
            border={["left"]}
            borderStyle="heavy"
            borderColor={c.primary}
            backgroundColor={c.codeBg}
            paddingX={1}
          >
            <text width="100%" wrapMode="word" fg={c.text}>
              {command}
            </text>
          </box>
        ) : (
          <text width="100%" wrapMode="word" fg={c.text}>
            {ask.question.trim()}
          </text>
        )}

        <box flexDirection="column" width="100%">
          {options.map((option, i) => {
            const active = i === selected;

            return (
              <box
                key={option.value}
                flexDirection="row"
                justifyContent="space-between"
                alignItems="center"
                height={1}
                paddingX={1}
                backgroundColor={active ? c.selection : c.panel}
              >
                <text wrapMode="none">
                  <span fg={active ? c.primary : c.faint}>{active ? "❯ " : "  "}</span>
                  {active ? (
                    <b fg={c.text}>{option.label}</b>
                  ) : (
                    <span fg={c.muted}>{option.label}</span>
                  )}
                </text>
                <text wrapMode="none" fg={c.dim}>
                  {option.keyHint}
                </text>
              </box>
            );
          })}
        </box>
      </Modal>
    );
  }

  return (
    <Modal
      title="Question"
      hint="esc to cancel"
      fraction={0.64}
      footer={
        <box flexDirection="row" gap={1} alignItems="center">
          <Hint keys="enter" label="send" />
          <Dot />
          <Hint keys="esc" label="cancel" />
        </box>
      }
    >
      <text width="100%" wrapMode="word" fg={c.text}>
        {ask.question.trim()}
      </text>

      <box
        flexDirection="row"
        alignItems="center"
        gap={1}
        border
        borderStyle="rounded"
        borderColor={c.border}
        backgroundColor={c.inputBg}
        paddingX={1}
      >
        <text fg={c.primary}>❯</text>
        <input
          focused
          flexGrow={1}
          placeholder="Type your answer…"
          backgroundColor={c.inputBg}
          focusedBackgroundColor={c.inputBg}
          textColor={c.text}
          focusedTextColor={c.text}
          placeholderColor={c.faint}
          onSubmit={(value) => ask.answer(value)}
        />
      </box>
    </Modal>
  );
}

/** Microphone is live; enter stops it and transcribes. */
export function VoiceOverlay({ stop }: { stop: () => void }) {
  const [frame, setFrame] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const finished = useRef(false);

  useEffect(() => {
    const spin = setInterval(() => setFrame((current) => (current + 1) % SPINNER.length), 90);
    const clock = setInterval(() => setSeconds((current) => current + 1), 1000);

    return () => {
      clearInterval(spin);
      clearInterval(clock);
    };
  }, []);

  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    stop();
  };

  useKeyboard((key) => {
    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      finish();
    }
  });

  const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  return (
    <Modal
      title="Voice input"
      hint="enter to stop"
      fraction={0.58}
      footer={<Hint keys="enter" label="stop & transcribe" />}
    >
      <box flexDirection="row" alignItems="center" gap={1}>
        <text fg={c.primary}>{SPINNER[frame]}</text>
        <text fg={c.text}>
          <b>Listening…</b>
        </text>
        <text fg={c.dim}>{elapsed}</text>
      </box>

      <text width="100%" wrapMode="word" fg={c.muted}>
        Speak now. Press enter to stop recording and transcribe with Whisper.
      </text>
    </Modal>
  );
}

/** OpenCode-style command palette opened with ctrl+p. */
export function CommandPalette({
  commands,
  onPick,
  onClose,
}: {
  commands: Array<[command: string, description: string]>;
  onPick: (command: string) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [index, setIndex] = useState(0);
  const [offset, setOffset] = useState(0);
  const { width } = useTerminalDimensions();

  const cardWidth = dialogWidth(width, 0.64);
  const rowWidth = cardWidth - 8; // border + modal paddingX + item paddingX
  const commandWidth = 12;
  const descriptionMax = Math.max(6, rowWidth - commandWidth);

  const needle = filter.trim().toLowerCase();
  const filtered = needle
    ? commands.filter(([command, description]) =>
        `${command} ${description}`.toLowerCase().includes(needle),
      )
    : commands;

  const visibleRows = 7;
  const clampedIndex = Math.min(index, Math.max(0, filtered.length - 1));

  useEffect(() => {
    setIndex(0);
    setOffset(0);
  }, [filter]);

  useEffect(() => {
    setOffset((current) => {
      if (clampedIndex < current) return clampedIndex;
      if (clampedIndex >= current + visibleRows) return clampedIndex - visibleRows + 1;
      return current;
    });
  }, [clampedIndex]);

  useKeyboard((key) => {
    if (key.ctrl || key.meta) return;

    if (key.name === "escape") {
      key.preventDefault();
      onClose();
      return;
    }

    if (key.name === "up") {
      key.preventDefault();
      if (filtered.length === 0) return;
      setIndex((clampedIndex - 1 + filtered.length) % filtered.length);
      return;
    }

    if (key.name === "down") {
      key.preventDefault();
      if (filtered.length === 0) return;
      setIndex((clampedIndex + 1) % filtered.length);
      return;
    }

    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      const picked = filtered[clampedIndex];
      if (picked) onPick(picked[0]);
      return;
    }

    if (key.name === "backspace") {
      key.preventDefault();
      setFilter((current) => current.slice(0, -1));
      return;
    }

    if (isPrintableKey(key)) {
      key.preventDefault();
      const char = key.name === "space" ? " " : key.sequence;
      setFilter((current) => current + char);
    }
  });

  const visible = filtered.slice(offset, offset + visibleRows);

  return (
    <Modal
      title="Commands"
      hint="esc to close"
      fraction={0.64}
      footer={
        <box flexDirection="row" gap={1} alignItems="center">
          <Hint keys="↑↓" label="move" />
          <Dot />
          <Hint keys="enter" label="run" />
          <Dot />
          <Hint keys="esc" label="close" />
        </box>
      }
    >
      <box height={1} flexDirection="row" gap={1}>
        <text fg={c.primary}>❯</text>
        {filter ? (
          <text wrapMode="none" fg={c.text}>
            {truncate(filter, Math.max(4, rowWidth - 4))}
            <span fg={c.primary}>█</span>
          </text>
        ) : (
          <text fg={c.faint} wrapMode="none">
            {"Type a command…"}
            <span fg={c.primary}>█</span>
          </text>
        )}
      </box>

      <box flexDirection="column" width="100%">
        {visible.length === 0 ? (
          <box paddingX={1} height={1}>
            <text fg={c.dim} wrapMode="none">
              {truncate(`No commands match “${filter}”`, rowWidth - 2)}
            </text>
          </box>
        ) : (
          visible.map(([command, description], i) => {
            const selected = offset + i === clampedIndex;

            return (
              <box
                key={command}
                flexDirection="row"
                alignItems="center"
                height={1}
                paddingX={1}
                backgroundColor={selected ? c.selection : c.panel}
              >
                <box width={commandWidth} flexShrink={0}>
                  <text wrapMode="none">
                    <span fg={selected ? c.primary : c.faint}>{selected ? "❯ " : "  "}</span>
                    {selected ? (
                      <b fg={c.text}>{truncate(command, commandWidth - 2)}</b>
                    ) : (
                      <span fg={c.text}>{truncate(command, commandWidth - 2)}</span>
                    )}
                  </text>
                </box>
                <text wrapMode="none" fg={selected ? c.muted : c.dim}>
                  {truncate(description, descriptionMax)}
                </text>
              </box>
            );
          })
        )}
      </box>
    </Modal>
  );
}
