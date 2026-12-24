import { resolveWorkspacePath } from "./file.utils";

/**
 * Conservative classifier for read-only shell commands that can be
 * auto-approved without prompting the user. Anything uncertain returns false
 * and goes through the normal approval dialog.
 */

const SAFE_COMMANDS = new Set([
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "tree",
  "file",
  "stat",
  "du",
  "which",
  "basename",
  "dirname",
  "realpath",
  "cut",
  "tr",
  "nl",
  "echo",
  "printf",
  "find",
  "git",
]);

const SAFE_GIT_SUBCOMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "blame",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "grep",
  "shortlog",
  "describe",
]);

const SAFE_GIT_BRANCH_FLAGS = new Set([
  "-a",
  "-r",
  "-v",
  "-vv",
  "--list",
  "--show-current",
  "--all",
  "--remotes",
  "--no-color",
]);

const SAFE_GIT_REMOTE_FLAGS = new Set(["-v", "--verbose"]);

const FIND_BLOCK_FLAGS = new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-delete",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
  "-L",
  "-H",
]);

const SECRET_TOKEN_PATTERN =
  /\.env(?!\.(?:example|sample)\b)|\bid_(?:rsa|ed25519)\b|\.(?:pem|key|p12|pfx)\b|(?:^|\/)\.ssh(?:\/|\b)|\.npmrc\b|\.netrc\b/i;

function tokenize(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!;

    if (quote) {
      if (ch === quote) {
        quote = null;
        continue;
      }
      if (quote === '"' && ch === "\\" && i + 1 < segment.length) {
        current += segment[++i];
        continue;
      }
      current += ch;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === "\\" && i + 1 < segment.length) {
      current += segment[++i];
      continue;
    }

    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }

    current += ch;
  }

  if (quote) return [];
  if (current) tokens.push(current);
  return tokens;
}

function isSafePathToken(token: string): boolean {
  if (token.includes("..")) return false;
  if (token.startsWith("/") || token.startsWith("~") || token.startsWith("\\")) return false;
  if (SECRET_TOKEN_PATTERN.test(token)) return false;
  return true;
}

function isSafeGit(tokens: string[]): boolean {
  if (tokens.length < 2) return false;

  const sub = tokens[1]!;
  const rest = tokens.slice(2);

  // `git -c key=val ...` can alter hooks/aliases/config and external commands.
  if (sub.startsWith("-")) return false;

  if (sub === "branch") {
    return rest.every((token) => SAFE_GIT_BRANCH_FLAGS.has(token));
  }

  if (sub === "remote") {
    return rest.every((token) => SAFE_GIT_REMOTE_FLAGS.has(token));
  }

  if (!SAFE_GIT_SUBCOMMANDS.has(sub)) return false;

  // `git diff --output=file` and external diff drivers can write or execute code.
  for (const token of rest) {
    if (/^--output(?:=|$)/i.test(token) || token === "-O") return false;
    if (token === "--ext-diff" || token === "--textconv") return false;
  }

  return true;
}

export function isSafeReadOnlyCommand(command: string, projectPath?: string): boolean {
  const raw = command.trim();
  if (!raw) return false;

  // Reject newlines, NULs, substitutions, variable expansion, redirection,
  // subshells, and background execution. `&&` is handled separately below.
  if (/[\n\r\0`$<>(){}!]/.test(raw)) return false;
  if (raw.replace(/&&/g, "").includes("&")) return false;

  const segments = raw.split(/&&|\|\||;|\|/);
  if (segments.length === 0) return false;

  for (const part of segments) {
    const segment = part.trim();
    if (!segment) return false;

    const tokens = tokenize(segment);
    if (tokens.length === 0) return false;

    const [cmd, ...args] = tokens;
    if (!cmd || cmd.includes("/") || !SAFE_COMMANDS.has(cmd)) return false;
    if (!tokens.every(isSafePathToken)) return false;
    if (projectPath && !tokens.every((token) => token.startsWith("-") || resolveWorkspacePath(projectPath, token).ok)) {
      return false;
    }

    if (cmd === "rg" || cmd === "grep") {
      if (args.some((arg) => /^--pre(?:-glob)?(?:=|$)/i.test(arg))) return false;
    }

    if (cmd === "find") {
      if (args.some((arg) => FIND_BLOCK_FLAGS.has(arg) || arg.startsWith("-fprint"))) return false;
    }

    if (cmd === "tree") {
      if (args.some((arg) => arg === "-l" || arg === "-o" || /^--output(?:=|$)/i.test(arg))) return false;
    }

    if (cmd === "git") {
      if (!isSafeGit(tokens)) return false;
    }
  }

  return true;
}
