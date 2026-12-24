/** CodePulse — an OpenCode-inspired warm-on-charcoal palette. OpenTUI takes plain hex strings. */

export const c = {
  bg: "#101012",
  panel: "#17171a",
  panelHigh: "#1f1f24",
  selection: "#2a2a32",
  inputBg: "#151518",
  border: "#2c2c33",
  borderSoft: "#202025",
  text: "#e4e4e7",
  muted: "#a1a1aa",
  dim: "#71717a",
  faint: "#52525b",
  primary: "#fab283",
  primaryDeep: "#f5a742",
  secondary: "#5c9cf5",
  accent: "#9d7cd8",
  green: "#7fd88f",
  red: "#e06c75",
  yellow: "#e5c07b",
  cyan: "#56b6c2",
  codeBg: "#141417",
} as const;

/** Braille frames for loading / working / tool-run indicators. */
export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export const HELP_LINES: Array<[command: string, description: string]> = [
  ["/models", "choose a model"],
  ["/model", "show the active model"],
  ["/new", "start a fresh session"],
  ["/sessions", "list / resume sessions"],
  ["/rename", "rename this session"],
  ["/delete", "delete this session"],
  ["/export", "export this session to markdown"],
  ["/mode", "ask | auto | readonly | plan"],
  ["/plan", "switch to inspect-only planning"],
  ["/permissions", "show mode & saved approvals"],
  ["/context", "show loaded project context files"],
  ["/clear", "wipe the session history"],
  ["/voice", "dictate with the local STT server"],
  ["/help", "show this list"],
  ["/quit", "exit CodePulse"],
];
