import { useEffect, useMemo, useState } from "react";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { c } from "../theme";
import { isPrintableKey } from "../keys";
import { dialogWidth, truncate, truncateStart } from "../format";

export type Choice<T> = {
  value: T;
  label: string;
  hint?: string;
  group?: string;
};

type Props<T> = {
  title: string;
  choices: Choice<T>[];
  onPick: (value: T) => void;
  onCancel: () => void;
};

type Row<T> =
  | { kind: "group"; key: string; label: string }
  | { kind: "item"; key: string; choice: Choice<T>; index: number };

/**
 * OpenCode-style selection dialog: a centred panel with a live filter, grouped
 * rows and a highlighted selection. Used for the model list and session list.
 */
export function Picker<T>({ title, choices, onPick, onCancel }: Props<T>) {
  const [filter, setFilter] = useState("");
  const [index, setIndex] = useState(0);
  const [offset, setOffset] = useState(0);
  const { width, height } = useTerminalDimensions();

  const needle = filter.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      needle
        ? choices.filter((choice) =>
            `${choice.label} ${choice.hint ?? ""} ${choice.group ?? ""}`
              .toLowerCase()
              .includes(needle),
          )
        : choices,
    [choices, needle],
  );

  // flat list of group headers + items so one scroll window handles both
  const rows = useMemo(() => {
    const result: Row<T>[] = [];
    let itemIndex = 0;
    let lastGroup: string | undefined;

    for (const choice of filtered) {
      if (choice.group && choice.group !== lastGroup) {
        result.push({ kind: "group", key: `group-${result.length}`, label: choice.group });
        lastGroup = choice.group;
      }

      result.push({ kind: "item", key: `item-${itemIndex}`, choice, index: itemIndex });
      itemIndex++;
    }

    return result;
  }, [filtered]);

  const maxListRows = Math.max(3, height - 15);
  const cardWidth = dialogWidth(width, 0.72);
  const innerWidth = cardWidth - 2; // outside border
  const rowWidth = innerWidth - 2; // item paddingX=1
  const footerInner = innerWidth - 4;
  const selectedRow = rows.findIndex((row) => row.kind === "item" && row.index === index);

  // reset the cursor whenever the query changes
  useEffect(() => {
    setIndex(0);
    setOffset(0);
  }, [filter]);

  // keep the highlighted row inside the visible window
  useEffect(() => {
    if (selectedRow < 0) return;

    setOffset((current) => {
      if (selectedRow < current) return selectedRow;
      if (selectedRow >= current + maxListRows) return selectedRow - maxListRows + 1;
      return current;
    });
  }, [selectedRow, maxListRows]);

  useKeyboard((key) => {
    if (key.ctrl || key.meta) return;

    if (key.name === "escape") {
      key.preventDefault();
      onCancel();
      return;
    }

    if (key.name === "up") {
      key.preventDefault();
      if (filtered.length === 0) return;
      const current = Math.min(index, filtered.length - 1);
      setIndex((current - 1 + filtered.length) % filtered.length);
      return;
    }

    if (key.name === "down") {
      key.preventDefault();
      if (filtered.length === 0) return;
      const current = Math.min(index, filtered.length - 1);
      setIndex((current + 1) % filtered.length);
      return;
    }

    if (key.name === "return" || key.name === "enter") {
      key.preventDefault();
      const picked = filtered[Math.min(index, filtered.length - 1)];
      if (picked) onPick(picked.value);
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

  const visible = rows.slice(offset, offset + maxListRows);
  const queryWidth = Math.max(4, rowWidth - 4);
  const hiddenAbove = offset > 0;
  const hiddenBelow = offset + maxListRows < rows.length;

  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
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
        {/* title */}
        <box
          flexDirection="row"
          justifyContent="space-between"
          alignItems="center"
          paddingX={2}
          height={1}
        >
          <text wrapMode="none">
            <span fg={c.primary}>◆ </span>
            <b fg={c.text}>{truncate(title, Math.max(6, innerWidth - 18))}</b>
          </text>
          <text wrapMode="none" fg={c.dim}>
            {`${filtered.length} of ${choices.length}`}
          </text>
        </box>

        {/* filter */}
        <box paddingX={2} height={1} flexDirection="row" gap={1}>
          <text fg={c.primary}>❯</text>
          {filter ? (
            <text fg={c.text} wrapMode="none">
              {truncateStart(filter, queryWidth)}
              <span fg={c.primary}>█</span>
            </text>
          ) : (
            <text fg={c.faint} wrapMode="none">
              {"type to filter…"}
              <span fg={c.primary}>█</span>
            </text>
          )}
        </box>

        <box height={1} border={["bottom"]} borderColor={c.borderSoft} />

        {/* list */}
        <box flexDirection="column" width="100%" paddingY={1}>
          {visible.length === 0 ? (
            <box paddingX={2} height={1}>
              <text fg={c.dim} wrapMode="none">
                {truncate(`No matches for “${filter}”`, innerWidth - 4)}
              </text>
            </box>
          ) : (
            visible.map((row, position) => {
              if (row.kind === "group") {
                return (
                  <box
                    key={row.key}
                    height={1}
                    paddingX={2}
                    marginTop={position === 0 || hiddenAbove ? 0 : 1}
                  >
                    <text fg={c.dim} wrapMode="none">
                      <b>{truncate(row.label.toUpperCase(), innerWidth - 4)}</b>
                    </text>
                  </box>
                );
              }

              const selected = row.index === index;
              const rawHint = row.choice.hint ?? "";
              const hintLimit = Math.min(rawHint.length, Math.max(8, rowWidth - 16));
              const hint = rawHint ? truncate(rawHint, hintLimit) : "";
              const labelMax = Math.max(
                6,
                rowWidth - 2 - (hint ? hint.length + 1 : 0),
              );
              const label = truncate(row.choice.label, labelMax);

              return (
                <box
                  key={row.key}
                  flexDirection="row"
                  justifyContent="space-between"
                  alignItems="center"
                  height={1}
                  paddingX={1}
                  backgroundColor={selected ? c.selection : c.panel}
                >
                  <text wrapMode="none">
                    <span fg={selected ? c.primary : c.faint}>{selected ? "❯ " : "  "}</span>
                    {selected ? (
                      <b fg={c.text}>{label}</b>
                    ) : (
                      <span fg={c.text}>{label}</span>
                    )}
                  </text>
                  {hint ? (
                    <text wrapMode="none" fg={selected ? c.muted : c.dim}>
                      {hint}
                    </text>
                  ) : null}
                </box>
              );
            })
          )}

          {hiddenBelow ? (
            <box height={1} paddingX={2}>
              <text fg={c.faint} wrapMode="none">
                {`↓ ${rows.length - offset - maxListRows} more`}
              </text>
            </box>
          ) : null}
        </box>

        <box height={1} border={["top"]} borderColor={c.borderSoft} />

        {/* footer hints */}
        <box
          flexDirection="row"
          justifyContent="space-between"
          alignItems="center"
          paddingX={2}
          height={1}
        >
          {footerInner < 48 ? null : (
            <text fg={c.faint} wrapMode="none">
              type to filter
            </text>
          )}
          {footerInner >= 48 ? (
            <box flexDirection="row" gap={1} alignItems="center">
              <text fg={c.muted} wrapMode="none">↑↓</text>
              <text fg={c.faint} wrapMode="none">move</text>
              <text fg={c.faint}>·</text>
              <text fg={c.muted} wrapMode="none">enter</text>
              <text fg={c.faint} wrapMode="none">select</text>
              <text fg={c.faint}>·</text>
              <text fg={c.muted} wrapMode="none">esc</text>
              <text fg={c.faint} wrapMode="none">back</text>
            </box>
          ) : footerInner >= 28 ? (
            <box flexDirection="row" gap={1} alignItems="center">
              <text fg={c.muted} wrapMode="none">↑↓</text>
              <text fg={c.faint} wrapMode="none">move</text>
              <text fg={c.faint}>·</text>
              <text fg={c.muted} wrapMode="none">enter</text>
              <text fg={c.faint} wrapMode="none">pick</text>
              <text fg={c.faint}>·</text>
              <text fg={c.muted} wrapMode="none">esc</text>
            </box>
          ) : (
            <text fg={c.faint} wrapMode="none">
              esc to cancel
            </text>
          )}
        </box>
      </box>
    </box>
  );
}
