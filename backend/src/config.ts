import fs from "fs";
import path from "path";
import type { PermissionMode } from "./types";
import { isSecretPath, resolveWorkspacePath } from "./utils/file.utils";

/**
 * Per-project configuration and context discovery.
 *
 * Everything lives under `<workspace>/.codepulse/` so a project can be moved
 * around without losing its CodePulse settings:
 *
 *   .codepulse/config.json       project settings (this file)
 *   .codepulse/permissions.json  persisted "always allow" decisions
 *   .codepulse/audit.jsonl       append-only tool audit log
 *   .codepulse/commands/*.md     custom slash commands
 *   .codepulse/exports/*.md      exported sessions
 */
export const CODEPULSE_DIR = ".codepulse";
export const CONFIG_FILE = "config.json";
export const PERMISSIONS_FILE = "permissions.json";
export const AUDIT_FILE = "audit.jsonl";
export const COMMANDS_DIR = "commands";
export const EXPORTS_DIR = "exports";

export const DEFAULT_CONTEXT_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  `${CODEPULSE_DIR}/context.md`,
];

const MAX_CONTEXT_FILE_CHARS = 20_000;
const MAX_CONTEXT_TOTAL_CHARS = 40_000;

export type ProjectConfig = {
  permissionMode?: PermissionMode;
  maxSteps?: number;
  contextFiles?: string[];
  autoAllow?: string[];
  fallbackModels?: string[];
};

export type ContextFile = {
  file: string;
  content: string;
  truncated: boolean;
};

export type CustomCommand = {
  name: string;
  description: string;
  body: string;
  file: string;
};

export function codepulseDir(projectPath: string): string {
  return path.join(projectPath, CODEPULSE_DIR);
}

export function projectConfigPath(projectPath: string): string {
  return path.join(codepulseDir(projectPath), CONFIG_FILE);
}

export function permissionsPath(projectPath: string): string {
  return path.join(codepulseDir(projectPath), PERMISSIONS_FILE);
}

export function auditPath(projectPath: string): string {
  return path.join(codepulseDir(projectPath), AUDIT_FILE);
}

export function commandsDir(projectPath: string): string {
  return path.join(codepulseDir(projectPath), COMMANDS_DIR);
}

export function exportsDir(projectPath: string): string {
  return path.join(codepulseDir(projectPath), EXPORTS_DIR);
}

export function ensureCodepulseDir(projectPath: string): string {
  const dir = codepulseDir(projectPath);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function isPermissionMode(value: unknown): value is PermissionMode {
  return value === "ask" || value === "auto" || value === "readonly" || value === "plan";
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.map((item) => String(item ?? "").trim()).filter(Boolean);
  return list.length > 0 ? list : undefined;
}

/** Read `.codepulse/config.json`; malformed or missing files are ignored. */
export function loadProjectConfig(projectPath: string): ProjectConfig {
  const raw = readJson<Record<string, unknown>>(projectConfigPath(projectPath));
  if (!raw || typeof raw !== "object") return {};

  const config: ProjectConfig = {};

  if (isPermissionMode(raw.permissionMode)) config.permissionMode = raw.permissionMode;

  if (typeof raw.maxSteps === "number" && Number.isFinite(raw.maxSteps) && raw.maxSteps > 0) {
    config.maxSteps = Math.floor(raw.maxSteps);
  }

  const contextFiles = stringList(raw.contextFiles);
  if (contextFiles) config.contextFiles = contextFiles;

  const autoAllow = stringList(raw.autoAllow);
  if (autoAllow) config.autoAllow = autoAllow;

  const fallbackModels = stringList(raw.fallbackModels);
  if (fallbackModels) config.fallbackModels = fallbackModels;

  return config;
}

/** Runtime override > environment > project config > "ask". */
export function resolvePermissionMode(
  projectPath: string,
  override?: PermissionMode,
): PermissionMode {
  if (isPermissionMode(override)) return override;

  const fromEnv = process.env.CODEPULSE_PERMISSION_MODE;
  if (isPermissionMode(fromEnv)) return fromEnv;

  const fromConfig = loadProjectConfig(projectPath).permissionMode;
  return isPermissionMode(fromConfig) ? fromConfig : "ask";
}

/** Load AGENTS.md / CLAUDE.md / .codepulse/context.md (or the configured list). */
export function loadProjectContext(
  projectPath: string,
  config: ProjectConfig = loadProjectConfig(projectPath),
): ContextFile[] {
  const requested = config.contextFiles ?? DEFAULT_CONTEXT_FILES;
  const files: ContextFile[] = [];
  let total = 0;

  for (const entry of requested) {
    if (total >= MAX_CONTEXT_TOTAL_CHARS) break;

    const resolved = resolveWorkspacePath(projectPath, entry);
    if (!resolved.ok) continue;
    if (isSecretPath(resolved.relative)) continue;

    try {
      const stat = fs.statSync(resolved.absolute);
      if (!stat.isFile() || stat.size === 0) continue;

      const raw = fs.readFileSync(resolved.absolute, "utf8");
      if (raw.includes("\0")) continue;

      const remaining = MAX_CONTEXT_TOTAL_CHARS - total;
      const budget = Math.min(MAX_CONTEXT_FILE_CHARS, remaining);
      const content = raw.slice(0, budget);
      const truncated = content.length < raw.length;

      files.push({ file: resolved.relative, content, truncated });
      total += content.length;
    } catch {
      // unreadable context files are skipped, never fatal
    }
  }

  return files;
}

function commandName(file: string): string | undefined {
  const base = path.basename(file, path.extname(file)).trim();
  if (!base) return undefined;

  const name = base
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "");

  return name || undefined;
}

function commandDescription(raw: string, fallback: string): string {
  const heading = /^#\s+(.+)$/m.exec(raw)?.[1]?.trim();
  if (heading) return heading.slice(0, 80);

  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("---"));

  return (firstLine ?? fallback).slice(0, 80);
}

/** Load custom slash commands from `.codepulse/commands/*.md`. */
export function loadCustomCommands(projectPath: string): CustomCommand[] {
  const dir = commandsDir(projectPath);

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const commands: CustomCommand[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".md") continue;

    const name = commandName(entry.name);
    if (!name) continue;

    try {
      const file = path.join(dir, entry.name);
      const body = fs.readFileSync(file, "utf8").trim();
      if (!body) continue;

      commands.push({
        name,
        description: commandDescription(body, `custom command from ${entry.name}`),
        body,
        file: path.join(COMMANDS_DIR, entry.name),
      });
    } catch {
      // skip unreadable command files
    }
  }

  return commands.sort((a, b) => a.name.localeCompare(b.name));
}

/** Fill `$ARGUMENTS` (or append the args) for a custom command invocation. */
export function renderCustomCommand(command: CustomCommand, args: string): string {
  const trimmed = args.trim();
  const body = command.body.includes("$ARGUMENTS")
    ? command.body.replaceAll("$ARGUMENTS", trimmed)
    : trimmed
      ? `${command.body}\n\nArguments: ${trimmed}`
      : command.body;

  return body.replace(/^#\s+.+\r?\n+/, "").trim();
}
