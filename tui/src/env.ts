import fs from "node:fs";
import path from "node:path";

/** Fallback for runtimes without process.loadEnvFile(). */
function parseEnvFile(file: string) {
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const match = /^\s*(?:export\s+)?([\w.]+)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;

    const key = match[1]!;
    const raw = (match[2] ?? "").trim().replace(/^(['"])(.*)\1$/, "$2");

    // never clobber something the shell already exported
    if (!(key in process.env)) process.env[key] = raw;
  }
}

/**
 * Bun only auto-loads `.env` from the working directory, but the keys live in
 * `backend/.env` while this app runs from `tui/` — so load both, explicitly.
 */
export function loadEnv() {
  const files = [
    path.resolve(import.meta.dir, "../../backend/.env"),
    path.resolve(import.meta.dir, "../.env"),
  ];

  for (const file of files) {
    if (!fs.existsSync(file)) continue;

    try {
      if (typeof process.loadEnvFile === "function") process.loadEnvFile(file);
      else parseEnvFile(file);
    } catch {
      // a malformed line must never block startup
    }
  }
}
