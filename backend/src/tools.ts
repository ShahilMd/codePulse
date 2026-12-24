import { memoryManager } from "./manager/memory.manager";
import type { ToolNames } from "./types";
import {
  bash,
  editFileTool,
  globFilesTool,
  grepFilesTool,
  listDirectoryTool,
  readFileTool,
  writeFileTool,
} from "./utils/tool.utils";

export const TOOL_IMPLEMENTATIONS: Record<ToolNames, any> = {
  BASH: bash,

  READ: readFileTool,
  WRITE: writeFileTool,
  EDIT: editFileTool,
  GLOB: globFilesTool,
  GREP: grepFilesTool,
  LS: listDirectoryTool,

  // handled directly by the agent loop (they need the ask bridge)
  ASK_QUESTION: async ({ questions }: { questions: string[] }) => {
    return { ok: true, questions };
  },

  CREATE_PLAN: async ({ summary, plan }: { summary: string; plan: string[] }) => {
    return { ok: true, plan, summary };
  },

  // handled directly by the agent loop so the TUI can render plan progress
  UPDATE_PLAN: async ({
    summary,
    steps,
  }: {
    summary?: string;
    steps?: Array<{ text: string; status: string }>;
  }) => {
    return { ok: true, summary, steps };
  },

  SAVE_MEMORY: async ({
    projectPath,
    fact,
  }: {
    projectPath: string;
    fact: string | string[];
  }) => {
    const facts = (Array.isArray(fact) ? fact : [fact])
      .map((item) => String(item ?? "").trim())
      .filter(Boolean);

    if (facts.length === 0) return { ok: false, error: "fact must not be empty." };

    const saved: string[] = [];
    for (const item of facts) {
      const id = crypto.randomUUID();
      memoryManager.saveMemory(projectPath, { id, fact: item });
      saved.push(id);
    }

    return { ok: true, saved, count: saved.length, projectPath };
  },

  GET_MEMORY: async ({ projectPath }: { projectPath: string }) => {
    return { ok: true, memories: memoryManager.getMemories(projectPath) };
  },

  DELETE_MEMORY: async ({
    projectPath,
    memoryIdToDelete,
  }: {
    projectPath: string;
    memoryIdToDelete: string;
  }) => {
    memoryManager.deleteMemories(projectPath, memoryIdToDelete);
    return { ok: true, deleted: memoryIdToDelete, projectPath };
  },
};
