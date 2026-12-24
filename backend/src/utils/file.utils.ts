import fs from "fs";
import path from "path";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  "target",
]);

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_GLOB_RESULTS = 300;
const MAX_GREP_MATCHES = 200;
const MAX_LINE_PREVIEW = 240;

type ToolError = { ok: false; error: string };

type ResolvedPath =
  | { ok: true; absolute: string; relative: string }
  | { ok: false; error: string };

/** Never let the model read/modify credential-like files through a tool. */
export function isSecretPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/").toLowerCase();
  const base = normalized.split("/").pop() ?? "";

  if (base === ".env" || (base.startsWith(".env.") && !base.endsWith(".example") && !base.endsWith(".sample"))) {
    return true;
  }

  if (base.endsWith(".pem") || base.endsWith(".key") || base.endsWith(".p12") || base.endsWith(".pfx")) {
    return true;
  }

  if (base === "id_rsa" || base === "id_ed25519" || base.startsWith("id_rsa.") || base.startsWith("id_ed25519.")) {
    return true;
  }

  if (base === ".npmrc" || base === ".netrc" || base === ".git-credentials") return true;
  if (
    normalized === ".ssh" ||
    normalized.startsWith(".ssh/") ||
    normalized.includes("/.ssh/") ||
    normalized.endsWith("/.ssh")
  ) {
    return true;
  }

  return false;
}

/**
 * CodePulse's own control files must not be rewritten by the model — otherwise
 * prompt injection could add itself to the bash allowlist or edit config.
 */
export function isControlPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/").toLowerCase();
  return (
    normalized === ".codepulse/permissions.json" ||
    normalized === ".codepulse/config.json" ||
    normalized === ".codepulse/audit.jsonl"
  );
}

function isOutside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

/**
 * Resolve a path component-by-component, following symlinks (including dangling
 * ones) so a link inside the workspace can never read/write/create outside it.
 * Returns the canonical absolute path plus its workspace-relative form.
 */
function resolveInsideRoot(
  realRoot: string,
  segments: string[]
): { ok: true; absolute: string } | { ok: false; error: string } {
  let queue = segments.filter((segment) => segment && segment !== ".");
  let resolved = realRoot;
  let symlinkHops = 0;

  while (queue.length > 0) {
    const segment = queue.shift()!;

    if (segment === "..") {
      return { ok: false, error: "Path resolves outside the workspace." };
    }

    const candidate = path.join(resolved, segment);

    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(candidate);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        // Nothing deeper can exist if this ancestor is missing.
        const destination = queue.length > 0 ? path.join(candidate, ...queue) : candidate;
        if (isOutside(realRoot, destination)) {
          return { ok: false, error: "Path resolves outside the workspace." };
        }
        return { ok: true, absolute: destination };
      }
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    if (stat.isSymbolicLink()) {
      symlinkHops++;
      if (symlinkHops > 40) {
        return { ok: false, error: "Too many levels of symbolic links." };
      }

      const link = fs.readlinkSync(candidate);
      const target = path.isAbsolute(link)
        ? path.normalize(link)
        : path.resolve(path.dirname(candidate), link);

      if (isOutside(realRoot, target)) {
        return { ok: false, error: "Path resolves outside the workspace." };
      }

      const targetRel = path.relative(realRoot, target);
      const targetSegments = targetRel ? targetRel.split(path.sep) : [];
      queue = [...targetSegments, ...queue];
      resolved = realRoot;
      continue;
    }

    resolved = candidate;
  }

  if (isOutside(realRoot, resolved)) {
    return { ok: false, error: "Path resolves outside the workspace." };
  }

  return { ok: true, absolute: resolved };
}

/** Resolve a path against the workspace and reject escapes (incl. symlink escapes). */
export function resolveWorkspacePath(projectPath: string, requested?: string): ResolvedPath {
  const root = path.resolve(projectPath);
  const raw = (requested ?? ".").trim() || ".";

  if (raw.includes("\0")) return { ok: false, error: "Invalid path." };

  const lexical = path.resolve(root, raw);
  if (isOutside(root, lexical)) {
    return { ok: false, error: `Path "${raw}" is outside the workspace.` };
  }

  let realRoot = root;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    // workspace itself may not exist yet; still resolve everything relative to its canonical parent
  }

  const relFromRoot = path.relative(root, lexical);
  const segments = relFromRoot ? relFromRoot.split(path.sep) : [];

  const resolved = resolveInsideRoot(realRoot, segments);
  if (!resolved.ok) {
    return {
      ok: false,
      error: resolved.error.includes(raw)
        ? resolved.error
        : `Path "${raw}": ${resolved.error}`,
    };
  }

  // Use canonical relative path so secret checks also apply through symlinks.
  const canonicalRelative = path.relative(realRoot, resolved.absolute).split(path.sep).join("/");
  if (isOutside(realRoot, resolved.absolute)) {
    return { ok: false, error: `Path "${raw}" resolves outside the workspace.` };
  }

  return { ok: true, absolute: resolved.absolute, relative: canonicalRelative || "." };
}

/** Small glob -> RegExp converter supporting **, *, ?, [abc], and {a,b}. */
export function globToRegExp(glob: string): RegExp {
  const g = glob.replace(/\\/g, "/");
  let out = "^";
  let i = 0;

  while (i < g.length) {
    const ch = g[i]!;

    if (ch === "*") {
      if (g[i + 1] === "*") {
        if (g[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 3;
        } else {
          out += ".*";
          i += 2;
        }
        continue;
      }
      out += "[^/]*";
      i++;
      continue;
    }

    if (ch === "?") {
      out += "[^/]";
      i++;
      continue;
    }

    if (ch === "{") {
      const end = g.indexOf("}", i);
      if (end !== -1) {
        const options = g
          .slice(i + 1, end)
          .split(",")
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join("|");
        out += `(?:${options})`;
        i = end + 1;
        continue;
      }
    }

    if (ch === "[") {
      const end = g.indexOf("]", i);
      if (end !== -1) {
        const cls = g.slice(i + 1, end).replace(/^!/, "^");
        out += `[${cls}]`;
        i = end + 1;
        continue;
      }
    }

    out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    i++;
  }

  return new RegExp(`${out}$`);
}

function normalizeGlob(pattern: string): string {
  const cleaned = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!cleaned) return "**/*";
  return cleaned.includes("/") ? cleaned : `**/${cleaned}`;
}

/** Depth-first walk, skipping heavy/ignored directories. Returning false stops the walk. */
function walkFiles(rootDir: string, onFile: (absolute: string, relFromRoot: string) => boolean | void): void {
  const visit = (dir: string): boolean => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return true;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        if (visit(full) === false) return false;
      } else if (entry.isFile()) {
        const rel = path.relative(rootDir, full).split(path.sep).join("/");
        if (onFile(full, rel) === false) return false;
      }
    }

    return true;
  };

  visit(rootDir);
}

export async function readFileTool({
  projectPath,
  path: requestedPath,
  offset,
  limit,
}: {
  projectPath: string;
  path: string;
  offset?: number;
  limit?: number;
}): Promise<Record<string, unknown> | ToolError> {
  const resolved = resolveWorkspacePath(projectPath, requestedPath);
  if (!resolved.ok) return resolved;

  if (isSecretPath(resolved.relative)) {
    return { ok: false, error: `Access to sensitive file "${resolved.relative}" is blocked.` };
  }

  try {
    const stat = fs.statSync(resolved.absolute);
    if (!stat.isFile()) return { ok: false, error: `Not a file: ${resolved.relative}` };
    if (stat.size > MAX_FILE_BYTES) {
      return {
        ok: false,
        error: `File is too large (${stat.size} bytes). Use GREP or a narrower BASH command to inspect it.`,
      };
    }

    const raw = fs.readFileSync(resolved.absolute, "utf8");
    if (raw.includes("\0")) return { ok: false, error: `Binary file: ${resolved.relative}` };

    const lines = raw.split(/\r?\n/);
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();

    const totalLines = lines.length;
    const start = Math.max(1, Math.min(totalLines || 1, Math.floor(offset ?? 1)));
    const maxLines = Math.max(1, Math.min(1000, Math.floor(limit ?? 200)));
    const end = Math.min(totalLines, start + maxLines - 1);
    const width = String(Math.max(totalLines, 1)).length;

    const content = lines
      .slice(start - 1, end)
      .map((line, index) => `${String(start + index).padStart(width)}: ${line}`)
      .join("\n");

    const truncated = end < totalLines;

    return {
      ok: true,
      path: resolved.relative,
      totalLines,
      offset: start,
      limit: maxLines,
      truncated,
      ...(truncated ? { nextOffset: end + 1 } : {}),
      content,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function writeFileTool({
  projectPath,
  path: requestedPath,
  content,
}: {
  projectPath: string;
  path: string;
  content: string;
}): Promise<Record<string, unknown> | ToolError> {
  const resolved = resolveWorkspacePath(projectPath, requestedPath);
  if (!resolved.ok) return resolved;

  if (isSecretPath(resolved.relative)) {
    return { ok: false, error: `Modifying sensitive file "${resolved.relative}" is blocked.` };
  }

  if (isControlPath(resolved.relative)) {
    return { ok: false, error: `Modifying CodePulse control file "${resolved.relative}" is blocked.` };
  }

  if (typeof content !== "string") return { ok: false, error: "content must be a string." };

  try {
    if (fs.existsSync(resolved.absolute) && fs.statSync(resolved.absolute).isDirectory()) {
      return { ok: false, error: `Path is a directory: ${resolved.relative}` };
    }

    fs.mkdirSync(path.dirname(resolved.absolute), { recursive: true });
    fs.writeFileSync(resolved.absolute, content, "utf8");

    return {
      ok: true,
      path: resolved.relative,
      bytes: Buffer.byteLength(content, "utf8"),
      lines: content.length === 0 ? 0 : content.split(/\r?\n/).length,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function editFileTool({
  projectPath,
  path: requestedPath,
  old_string,
  new_string,
  replace_all,
}: {
  projectPath: string;
  path: string;
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}): Promise<Record<string, unknown> | ToolError> {
  const resolved = resolveWorkspacePath(projectPath, requestedPath);
  if (!resolved.ok) return resolved;

  if (isSecretPath(resolved.relative)) {
    return { ok: false, error: `Modifying sensitive file "${resolved.relative}" is blocked.` };
  }

  if (isControlPath(resolved.relative)) {
    return { ok: false, error: `Modifying CodePulse control file "${resolved.relative}" is blocked.` };
  }

  if (typeof old_string !== "string" || old_string.length === 0) {
    return { ok: false, error: "old_string must be a non-empty string." };
  }

  if (typeof new_string !== "string") return { ok: false, error: "new_string must be a string." };
  if (old_string === new_string) return { ok: false, error: "old_string and new_string are identical." };

  try {
    if (!fs.existsSync(resolved.absolute)) {
      return { ok: false, error: `File not found: ${resolved.relative}` };
    }

    const stat = fs.statSync(resolved.absolute);
    if (!stat.isFile()) return { ok: false, error: `Not a file: ${resolved.relative}` };

    const raw = fs.readFileSync(resolved.absolute, "utf8");
    const occurrences = raw.split(old_string).length - 1;

    if (occurrences === 0) {
      return {
        ok: false,
        error: `old_string was not found in ${resolved.relative}. Read the file and copy the exact text.`,
      };
    }

    if (occurrences > 1 && !replace_all) {
      return {
        ok: false,
        error: `old_string matched ${occurrences} times in ${resolved.relative}. Add more surrounding context or pass replace_all: true.`,
      };
    }

    // Use a replacer function so `$&`/`$1` in new_string are treated literally.
    const updated = replace_all
      ? raw.split(old_string).join(new_string)
      : raw.replace(old_string, () => new_string);
    fs.writeFileSync(resolved.absolute, updated, "utf8");

    return {
      ok: true,
      path: resolved.relative,
      replacements: replace_all ? occurrences : 1,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function globFilesTool({
  projectPath,
  pattern,
  path: searchPath,
}: {
  projectPath: string;
  pattern: string;
  path?: string;
}): Promise<Record<string, unknown> | ToolError> {
  if (typeof pattern !== "string" || pattern.trim().length === 0) {
    return { ok: false, error: "pattern is required." };
  }

  const resolved = resolveWorkspacePath(projectPath, searchPath ?? ".");
  if (!resolved.ok) return resolved;
  if (!fs.existsSync(resolved.absolute)) return { ok: false, error: `Path not found: ${resolved.relative}` };

  let matcher: RegExp;
  try {
    matcher = globToRegExp(normalizeGlob(pattern));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  const files: string[] = [];
  let truncated = false;
  const root = path.resolve(projectPath);

  const consider = (absolute: string, relFromSearch: string) => {
    const relWorkspace = path.relative(root, absolute).split(path.sep).join("/");
    if (isSecretPath(relWorkspace)) return true;
    if (!matcher.test(relFromSearch) && !matcher.test(relWorkspace)) return true;

    files.push(relWorkspace);
    if (files.length >= MAX_GLOB_RESULTS) {
      truncated = true;
      return false;
    }
    return true;
  };

  try {
    const stat = fs.statSync(resolved.absolute);
    if (stat.isFile()) {
      consider(resolved.absolute, path.basename(resolved.absolute));
    } else if (stat.isDirectory()) {
      walkFiles(resolved.absolute, consider);
    } else {
      return { ok: false, error: `Unsupported path: ${resolved.relative}` };
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  files.sort();

  return {
    ok: true,
    path: resolved.relative,
    pattern,
    count: files.length,
    truncated,
    files,
  };
}

export async function grepFilesTool({
  projectPath,
  pattern,
  path: searchPath,
  include,
  case_sensitive,
}: {
  projectPath: string;
  pattern: string;
  path?: string;
  include?: string;
  case_sensitive?: boolean;
}): Promise<Record<string, unknown> | ToolError> {
  if (typeof pattern !== "string" || pattern.length === 0) return { ok: false, error: "pattern is required." };

  let regex: RegExp;
  try {
    regex = new RegExp(pattern, case_sensitive ? "" : "i");
  } catch (error) {
    return {
      ok: false,
      error: `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const resolved = resolveWorkspacePath(projectPath, searchPath ?? ".");
  if (!resolved.ok) return resolved;
  if (!fs.existsSync(resolved.absolute)) return { ok: false, error: `Path not found: ${resolved.relative}` };

  const includeMatcher =
    typeof include === "string" && include.trim().length > 0
      ? globToRegExp(normalizeGlob(include))
      : null;

  const root = path.resolve(projectPath);
  const matches: string[] = [];
  let truncated = false;

  const searchFile = (absolute: string, relFromSearch: string): boolean => {
    const relWorkspace = path.relative(root, absolute).split(path.sep).join("/");
    if (isSecretPath(relWorkspace)) return true;
    if (includeMatcher && !includeMatcher.test(relFromSearch) && !includeMatcher.test(relWorkspace)) {
      return true;
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(absolute);
    } catch {
      return true;
    }

    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return true;

    let raw: string;
    try {
      raw = fs.readFileSync(absolute, "utf8");
    } catch {
      return true;
    }

    if (raw.includes("\0")) return true;

    const lines = raw.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index] ?? "";
      if (!regex.test(line)) continue;

      matches.push(`${relWorkspace}:${index + 1}: ${line.trim().slice(0, MAX_LINE_PREVIEW)}`);
      if (matches.length >= MAX_GREP_MATCHES) {
        truncated = true;
        return false;
      }
    }

    return true;
  };

  try {
    const stat = fs.statSync(resolved.absolute);
    if (stat.isFile()) {
      searchFile(resolved.absolute, path.basename(resolved.absolute));
    } else if (stat.isDirectory()) {
      walkFiles(resolved.absolute, searchFile);
    } else {
      return { ok: false, error: `Unsupported path: ${resolved.relative}` };
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  return {
    ok: true,
    path: resolved.relative,
    pattern,
    count: matches.length,
    truncated,
    matches,
  };
}

export async function listDirectoryTool({
  projectPath,
  path: requestedPath,
}: {
  projectPath: string;
  path?: string;
}): Promise<Record<string, unknown> | ToolError> {
  const resolved = resolveWorkspacePath(projectPath, requestedPath ?? ".");
  if (!resolved.ok) return resolved;
  if (!fs.existsSync(resolved.absolute)) return { ok: false, error: `Path not found: ${resolved.relative}` };

  try {
    const stat = fs.statSync(resolved.absolute);
    if (!stat.isDirectory()) return { ok: false, error: `Not a directory: ${resolved.relative}` };

    const entries = fs
      .readdirSync(resolved.absolute, { withFileTypes: true })
      .filter((entry) => !(entry.isDirectory() && IGNORED_DIRS.has(entry.name)))
      .filter((entry) => !isSecretPath(path.join(resolved.relative, entry.name)))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    const truncated = entries.length > 300;
    const names = entries
      .slice(0, 300)
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));

    return { ok: true, path: resolved.relative, count: names.length, truncated, entries: names };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
