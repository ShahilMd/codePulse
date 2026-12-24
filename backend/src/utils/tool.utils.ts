import path from "path";
import { fileURLToPath } from "url";
import { spawn } from "child_process";

export { askQuestion, closeInput } from "./input";
export {
  readFileTool,
  writeFileTool,
  editFileTool,
  globFilesTool,
  grepFilesTool,
  listDirectoryTool,
} from "./file.utils";
export { isSafeReadOnlyCommand } from "./command-safety";

const currentFile = fileURLToPath(import.meta.url);
const currentDirectory = path.dirname(currentFile);
export const projectRoot = path.resolve(currentDirectory, "../../../template");
export const MESSAGES_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../messages.json");
export const SESSIONS_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../sessions.json");
export const MEMORY_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../memory.json");

export type BashResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
};

const MAX_CAPTURE_CHARS = 200_000;

function defaultTimeoutMs(): number {
  const configured = Number(process.env.CODEPULSE_BASH_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 120_000;
}

export async function bash({
  command,
  projectPath,
  signal,
  timeoutMs = defaultTimeoutMs(),
}: {
  command: string;
  projectPath: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<BashResult> {
  const startedAt = Date.now();

  if (signal?.aborted) {
    return {
      ok: false,
      stdout: "",
      stderr: "Command aborted.",
      exitCode: null,
      timedOut: false,
      aborted: true,
      durationMs: 0,
    };
  }

  return new Promise<BashResult>((resolve) => {
    // the original target was WSL; fall back to plain bash elsewhere
    const isWsl = process.platform === "win32" || Boolean(process.env.WSL_DISTRO_NAME);
    const shell: [string, string[]] = isWsl
      ? ["wsl", ["bash", "-lc", command]]
      : ["bash", ["-lc", command]];

    const child = spawn(shell[0], shell[1], {
      cwd: projectPath,
      env: process.env,
      detached: process.platform !== "win32",
    });

    let stdout = "";
    let stderr = "";
    let aborted = false;
    let timedOut = false;
    let done = false;

    const killChild = () => {
      if (process.platform !== "win32" && child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
          return;
        } catch {
          // fall through to child.kill
        }
      }
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    };

    const finish = (exitCode: number | null, extraError?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);

      if (extraError) stderr += `${stderr ? "\n" : ""}${extraError}`;
      if (aborted && !stderr) stderr = "Command aborted.";
      if (timedOut) {
        stderr += `${stderr ? "\n" : ""}[command timed out after ${timeoutMs}ms]`;
      }

      resolve({
        ok: !aborted && !timedOut && exitCode === 0,
        stdout,
        stderr,
        exitCode,
        timedOut,
        aborted,
        durationMs: Date.now() - startedAt,
      });
    };

    const onAbort = () => {
      aborted = true;
      killChild();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, timeoutMs);

    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();

    child.stdout.on("data", (chunk: Buffer | string) => {
      if (stdout.length >= MAX_CAPTURE_CHARS) return;
      stdout += chunk.toString().slice(0, MAX_CAPTURE_CHARS - stdout.length);
    });

    child.stderr.on("data", (chunk: Buffer | string) => {
      if (stderr.length >= MAX_CAPTURE_CHARS) return;
      stderr += chunk.toString().slice(0, MAX_CAPTURE_CHARS - stderr.length);
    });

    child.on("error", (error) => finish(null, error.message));

    child.on("close", (code) => finish(code));
  });
}

const MAX_RESULT_LENGTH_ALLOWED = 3000;

function truncate(text: string): string {
  if (text.length <= MAX_RESULT_LENGTH_ALLOWED) return text;

  const kept = text.slice(0, MAX_RESULT_LENGTH_ALLOWED);
  const remaining = text.length - MAX_RESULT_LENGTH_ALLOWED;

  return `${kept} [...truncated, ${remaining} more characters. Narrow your command (e.g. head/grep) if you need the rest.]`;
}

export function truncateResult(result: Partial<BashResult>) {
  return {
    ok: result.ok ?? false,
    stdout: truncate(result.stdout ?? ""),
    stderr: truncate(result.stderr ?? ""),
    exitCode: result.exitCode ?? null,
    timedOut: result.timedOut ?? false,
    aborted: result.aborted ?? false,
    durationMs: result.durationMs,
  };
}
