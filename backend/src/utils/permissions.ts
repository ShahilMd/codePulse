import fs from "fs";
import path from "path";
import type { PermissionMode, ToolNames } from "../types";
import {
  auditPath,
  ensureCodepulseDir,
  permissionsPath,
  type ProjectConfig,
} from "../config";
import { isSafeReadOnlyCommand } from "./command-safety";

/**
 * Permission decisions for tool calls.
 *
 * The agent loop asks this module whether a call may run, needs the user, or is
 * refused outright. "Always allow" answers are persisted per project, and every
 * call is appended to `.codepulse/audit.jsonl`.
 */

export type ToolRisk = "read" | "write" | "exec" | "plan" | "ask" | "state";

const TOOL_RISK: Record<ToolNames, ToolRisk> = {
  READ: "read",
  GLOB: "read",
  GREP: "read",
  LS: "read",
  WRITE: "write",
  EDIT: "write",
  BASH: "exec",
  ASK_QUESTION: "ask",
  CREATE_PLAN: "plan",
  UPDATE_PLAN: "plan",
  SAVE_MEMORY: "state",
  GET_MEMORY: "read",
  DELETE_MEMORY: "state",
};

export type PermissionDecision = {
  action: "allow" | "deny" | "ask";
  reason?: string;
};

export type PersistedPermissions = {
  bash: string[];
  tools: string[];
};

export type AuditEntry = {
  ts: string;
  tool: string;
  decision: "allow" | "deny" | "approved" | "denied";
  ok?: boolean;
  durationMs?: number;
  exitCode?: number | null;
  summary?: string;
  args?: string;
};

/** Catastrophic commands that are refused even in auto mode. */
const DANGEROUS_PATTERNS: RegExp[] = [
  /(?:^|[;&|]\s*)rm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(?:\/|~|\$HOME)(?:\s|$|\/)/,
  /\bmkfs(?:\.\w+)?\b/,
  /\bdd\b[^\n]*\bof=\/dev\//,
  /:\s*\(\s*\)\s*\{[^\n]*:\s*\|\s*:/, // fork bomb
  /\b(?:shutdown|reboot|halt|poweroff)\b/,
  /\bsudo\b/,
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:ba|z|da)?sh\b/,
  /\bchmod\s+(?:-R\s+)?777\s+\/(?:\s|$)/,
  /\b(?:>|tee)\s*\/dev\/(?:sd|nvme|hd)/,
];

/** Recoverable but destructive commands that still need a human in auto mode. */
const DESTRUCTIVE_PATTERNS: RegExp[] = [
  /\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+)+/,
  /\bgit\s+reset\s+--hard\b/,
  /\bgit\s+clean\s+-[a-zA-Z]*f/,
  /\bgit\s+checkout\s+--\s+\./,
  /\bgit\s+restore\b/,
  /\bgit\s+push\b[^\n]*\s(?:--force|-f)\b/,
  /\b(?:chmod|chown)\s+-R\b/,
  /\btruncate\b/,
  /\b(?:kill|pkill|killall)\b/,
  /\b(?:npm|bun|yarn|pnpm)\s+(?:publish|unpublish)\b/,
  /\b(?:docker|kubectl)\b[^\n]*\b(?:rm|delete|prune)\b/,
];

export function toolRisk(name: ToolNames): ToolRisk {
  return TOOL_RISK[name] ?? "exec";
}

export function isDangerousCommand(command: string): boolean {
  return DANGEROUS_PATTERNS.some((pattern) => pattern.test(command));
}

export function isDestructiveCommand(command: string): boolean {
  return DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(command));
}

function readPermissions(projectPath: string): PersistedPermissions {
  try {
    const raw = JSON.parse(fs.readFileSync(permissionsPath(projectPath), "utf8")) as unknown;
    if (!raw || typeof raw !== "object") return { bash: [], tools: [] };

    const record = raw as Record<string, unknown>;
    const bash = Array.isArray(record.bash)
      ? record.bash.map((item) => String(item ?? "").trim()).filter(Boolean)
      : [];
    const tools = Array.isArray(record.tools)
      ? record.tools.map((item) => String(item ?? "").trim()).filter(Boolean)
      : [];

    return { bash, tools };
  } catch {
    return { bash: [], tools: [] };
  }
}

function writePermissions(projectPath: string, permissions: PersistedPermissions): void {
  ensureCodepulseDir(projectPath);
  fs.writeFileSync(
    permissionsPath(projectPath),
    `${JSON.stringify(permissions, null, 2)}\n`,
    "utf8",
  );
}

export function loadPermissions(projectPath: string): PersistedPermissions {
  return readPermissions(projectPath);
}

export function saveBashAllow(projectPath: string, command: string): void {
  const trimmed = command.trim();
  if (!trimmed) return;

  const permissions = readPermissions(projectPath);
  if (permissions.bash.includes(trimmed)) return;

  permissions.bash.push(trimmed);
  writePermissions(projectPath, permissions);
}

export function saveToolAllow(projectPath: string, tool: string): void {
  const name = tool.trim();
  if (!name) return;

  const permissions = readPermissions(projectPath);
  if (permissions.tools.includes(name)) return;

  permissions.tools.push(name);
  writePermissions(projectPath, permissions);
}

export function isBashAllowed(projectPath: string, command: string): boolean {
  return readPermissions(projectPath).bash.includes(command.trim());
}

function autoAllowReadOnly(): boolean {
  const value = process.env.CODEPULSE_AUTO_ALLOW_READONLY?.toLowerCase();
  return value !== "0" && value !== "false" && value !== "no";
}

function commandOf(args: Record<string, unknown>): string {
  return typeof args.command === "string" ? args.command.trim() : "";
}

/**
 * Decide whether a tool call may run.
 *
 * `config.autoAllow` entries are treated like persisted bash approvals, which
 * makes a project config able to pre-approve routine commands (tests, linters).
 */
export function decideToolCall({
  mode,
  name,
  args,
  projectPath,
  config,
}: {
  mode: PermissionMode;
  name: ToolNames;
  args: Record<string, unknown>;
  projectPath: string;
  config?: ProjectConfig;
}): PermissionDecision {
  const risk = toolRisk(name);

  if (mode === "readonly" || mode === "plan") {
    if (risk === "read" || risk === "ask" || risk === "plan") {
      return { action: "allow" };
    }

    if (risk === "exec") {
      const command = commandOf(args);
      if (command && autoAllowReadOnly() && isSafeReadOnlyCommand(command, projectPath)) {
        return { action: "allow" };
      }

      return {
        action: "deny",
        reason: `Permission mode "${mode}" is inspect-only. Switch modes with /mode ask to modify files or run commands.`,
      };
    }

    return {
      action: "deny",
      reason: `Permission mode "${mode}" is inspect-only. Switch modes with /mode ask to modify files.`,
    };
  }

  if (name === "BASH") {
    const command = commandOf(args);

    if (!command) return { action: "allow" };

    if (isDangerousCommand(command)) {
      return {
        action: "deny",
        reason: "This command is blocked because it is destructive to the machine or workspace.",
      };
    }

    if (mode === "auto") {
      if (isDestructiveCommand(command)) {
        return {
          action: "ask",
          reason: "This command is destructive, so auto mode still asks before running it.",
        };
      }
      return { action: "allow" };
    }

    const configured = config?.autoAllow?.includes(command) ?? false;

    if (
      configured ||
      isBashAllowed(projectPath, command) ||
      (autoAllowReadOnly() && isSafeReadOnlyCommand(command, projectPath))
    ) {
      return { action: "allow" };
    }

    return { action: "ask" };
  }

  return { action: "allow" };
}

function shortArgs(args: Record<string, unknown>): string {
  const candidate =
    (typeof args.command === "string" && args.command) ||
    (typeof args.path === "string" && args.path) ||
    (typeof args.pattern === "string" && args.pattern) ||
    "";

  const text = candidate.replace(/\s+/g, " ").trim();
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/** Append one JSON line; auditing must never break a turn. */
export function appendAudit(projectPath: string, entry: AuditEntry): void {
  try {
    ensureCodepulseDir(projectPath);
    fs.appendFileSync(auditPath(projectPath), `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    // best effort only
  }
}

export function auditToolCall({
  projectPath,
  tool,
  decision,
  args,
  ok,
  durationMs,
  exitCode,
  summary,
}: {
  projectPath: string;
  tool: string;
  decision: AuditEntry["decision"];
  args?: Record<string, unknown>;
  ok?: boolean;
  durationMs?: number;
  exitCode?: number | null;
  summary?: string;
}): void {
  appendAudit(projectPath, {
    ts: new Date().toISOString(),
    tool,
    decision,
    ...(args ? { args: shortArgs(args) } : {}),
    ...(ok != null ? { ok } : {}),
    ...(durationMs != null ? { durationMs } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(summary ? { summary } : {}),
  });
}

export function permissionsFile(projectPath: string): string {
  return path.relative(projectPath, permissionsPath(projectPath));
}
