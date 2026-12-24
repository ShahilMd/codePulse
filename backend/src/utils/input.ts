import readline from "readline";
import { stdin as input, stdout as output } from "process";

/**
 * Single owner of stdin for CodePulse.
 *
 * The agent loop asks for approvals through `askQuestion`, and the TUI runs
 * interactive selectors through `selectFromList`. Both need to be the only
 * consumer of stdin at any given moment, so they share this module.
 */

let rl: readline.Interface | null = null;

function getReadline(): readline.Interface {
  if (!rl) {
    rl = readline.createInterface({ input, output, terminal: true });
    rl.on("close", () => {
      rl = null;
    });
  }

  return rl;
}

function closeReadline() {
  if (rl) {
    rl.close();
    rl = null;
  }
}

export function askQuestion(question: string): Promise<string> {
  const iface = getReadline();

  return new Promise<string>((resolve) => {
    iface.question(question, (answer) => resolve(answer));
  });
}

export function closeInput() {
  closeReadline();
}

export type SelectOption<T> = {
  value: T;
  label: string;
  /** dim, right aligned */
  hint?: string;
  /** options sharing a group get a section header */
  group?: string;
};

export type SelectConfig<T> = {
  title: string;
  options: SelectOption<T>[];
  /** shown while the filter box is empty */
  filterHint?: string;
  /** how many options are visible at once */
  pageSize?: number;
  /** start here instead of the first option */
  initialIndex?: number;
  /** returns null when the user cancels (esc / ctrl+c) */
  onCancel?: () => void;
};

const VISIBLE_DEFAULT = 12;

function visibleWidth(text: string): number {
  // strip ANSI so width math stays honest
  return text.replace(/\x1b\[[0-9;]*m/g, "").length;
}

function padTo(text: string, width: number): string {
  const padding = Math.max(0, width - visibleWidth(text));
  return text + " ".repeat(padding);
}

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];

  for (const paragraph of text.split("\n")) {
    if (paragraph.length <= width) {
      lines.push(paragraph);
      continue;
    }

    let remaining = paragraph;
    while (remaining.length > width) {
      let cut = remaining.lastIndexOf(" ", width);
      if (cut <= 0) cut = width;
      lines.push(remaining.slice(0, cut));
      remaining = remaining.slice(cut).trimStart();
    }
    if (remaining) lines.push(remaining);
  }

  return lines;
}

/**
 * Arrow-key (type-to-filter) list picker. Resolves to the chosen value, or
 * null if the user pressed esc / ctrl+c.
 */
export async function selectFromList<T>(config: SelectConfig<T>): Promise<T | null> {
  const pageSize = config.pageSize ?? VISIBLE_DEFAULT;

  // fallback for non interactive shells
  if (!input.isTTY || !output.isTTY) {
    return selectViaNumberedList(config);
  }

  closeReadline();
  readline.emitKeypressEvents(input);

  const wasRaw = Boolean(input.isRaw);
  input.setRawMode(true);
  input.resume();
  input.setEncoding("utf8");

  let filter = "";
  let active = Math.min(config.initialIndex ?? 0, Math.max(0, config.options.length - 1));
  let scroll = 0;
  let paintedLines = 0;
  let cancelled = false;

  const filtered = () => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return config.options.map((option, index) => ({ option, index }));

    return config.options
      .map((option, index) => ({ option, index }))
      .filter(({ option }) =>
        `${option.label} ${option.hint ?? ""}`.toLowerCase().includes(needle)
      );
  };

  const buildFrame = (): string => {
    const matches = filtered();

    if (active >= matches.length) active = Math.max(0, matches.length - 1);
    if (active < scroll) scroll = active;
    if (active >= scroll + pageSize) scroll = active - pageSize + 1;

    const window = matches.slice(scroll, scroll + pageSize);
    const width = Math.min(80, Math.max(30, output.columns ?? 80));

    const lines: string[] = [];
    lines.push(`\x1b[1m${config.title}\x1b[0m`);

    const query = filter.length > 0 ? filter : (config.filterHint ?? "");
    lines.push(
      filter.length > 0
        ? `\x1b[36m  / ${query}\x1b[0m`
        : `\x1b[2m  ${query}\x1b[0m`
    );
    lines.push("");

    if (matches.length === 0) {
      lines.push("  \x1b[33mno models match that filter\x1b[0m");
    }

    let previousGroup: string | undefined;
    for (const { option, index } of window) {
      if (option.group && option.group !== previousGroup) {
        lines.push(`  \x1b[35m${option.group}\x1b[0m`);
        previousGroup = option.group;
      }

      const isActive = index === matches[active]?.index;
      const marker = isActive ? "\x1b[36m❯\x1b[0m" : " ";
      const label = option.hint
        ? `${padTo(option.label, Math.max(10, width - visibleWidth(option.hint) - 6))}\x1b[2m${option.hint}\x1b[0m`
        : option.label;

      lines.push(
        isActive
          ? `  ${marker} \x1b[7m${label}\x1b[0m`
          : `  ${marker} ${label}`
      );
    }

    lines.push("");
    lines.push(
      `\x1b[2m  ${matches.length} shown · ↑/↓ move · enter select · type to filter · esc back\x1b[0m`
    );

    return lines.join("\n");
  };

  const paint = () => {
    const frame = buildFrame();

    if (paintedLines > 0) {
      if (paintedLines > 1) output.write(`\x1b[${paintedLines - 1}A`);
      output.write("\r\x1b[J");
    }

    output.write(frame);
    paintedLines = frame.split("\n").length;
  };

  function onKeypress(_sequence: string, key: readline.Key) {
    if (!key) return;

    const matches = filtered();

    switch (key.name) {
      case "up":
        active = Math.max(0, active - 1);
        break;
      case "down":
        active = Math.min(Math.max(0, matches.length - 1), active + 1);
        break;
      case "pageup":
        active = Math.max(0, active - pageSize);
        break;
      case "pagedown":
        active = Math.min(Math.max(0, matches.length - 1), active + pageSize);
        break;
      case "home":
        active = 0;
        break;
      case "end":
        active = Math.max(0, matches.length - 1);
        break;
      case "return":
      case "enter": {
        const chosen = matches[active];
        cleanup(chosen ? chosen.option.value : null);
        return;
      }
      case "escape":
      case "backspace": {
        if (key.name === "backspace") {
          if (filter.length === 0) break;
          filter = filter.slice(0, -1);
          active = 0;
          scroll = 0;
          break;
        }
        cancelled = true;
        cleanup(null);
        return;
      }
      case "c":
        if (key.ctrl) {
          cancelled = true;
          cleanup(null);
          return;
        }
        break;
      case "d":
        if (key.ctrl) {
          cancelled = true;
          cleanup(null);
          return;
        }
        break;
      default:
        break;
    }

    if (key.name && key.name.length === 1 && !key.ctrl && !key.meta) {
      filter += key.sequence ?? key.name;
      active = 0;
      scroll = 0;
    } else if (key.sequence && key.sequence.length === 1 && !key.ctrl && !key.meta) {
      filter += key.sequence;
      active = 0;
      scroll = 0;
    }

    paint();
  }

  let resolveDone: (value: T | null) => void;
  const done = new Promise<T | null>((res) => {
    resolveDone = res;
  });

  function cleanup(value: T | null) {
    input.off("keypress", onKeypress);
    if (!wasRaw) input.setRawMode(false);
    input.pause();

    if (paintedLines > 0) {
      if (paintedLines > 1) output.write(`\x1b[${paintedLines - 1}A`);
      output.write("\r\x1b[J");
    }
    paintedLines = 0;
    output.write("\n");

    resolveDone(value);
  }

  input.on("keypress", onKeypress);
  paint();

  const result = await done;

  if (result === null && cancelled) config.onCancel?.();

  return result;
}

/** Piped/non-TTY terminals get a plain numbered menu instead. */
async function selectViaNumberedList<T>(config: SelectConfig<T>): Promise<T | null> {
  console.log(`\n${config.title}`);

  config.options.forEach((option, index) => {
    const hint = option.hint ? `  (${option.hint})` : "";
    console.log(`  ${index + 1}. ${option.label}${hint}`);
  });

  const answer = (await askQuestion("\nPick a number (enter cancels): ")).trim();
  if (!answer) return null;

  const index = Number.parseInt(answer, 10) - 1;
  const option = config.options[index];
  if (!option) {
    console.log("Not a valid option.");
    return null;
  }

  return option.value;
}
