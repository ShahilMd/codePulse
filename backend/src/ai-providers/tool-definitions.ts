import type { FunctionTool } from "../types";

/**
 * Single source of truth for every CodePulse tool. Providers adapt this list
 * (OpenAI Responses accepts it directly, OpenRouter flattens it to chat
 * completions, Gemini maps it to function declarations).
 */
export const TOOL_DEFINITIONS: FunctionTool[] = [
  {
    type: "function",
    name: "READ",
    strict: false,
    description:
      "Read a UTF-8 text file inside the workspace. Returns numbered lines. Use offset/limit for large files (offset is 1-based, default limit 200 lines).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
        offset: { type: "integer", description: "1-based line number to start from (default 1)." },
        limit: { type: "integer", description: "Maximum lines to return (default 200, max 1000)." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "WRITE",
    strict: false,
    description:
      "Create or overwrite a file inside the workspace. Creates parent directories. Prefer EDIT for small changes to existing files.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
        content: { type: "string", description: "Full file contents to write." },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "EDIT",
    strict: false,
    description:
      "Replace an exact string in an existing workspace file. old_string must match uniquely unless replace_all is true. Read the file first.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
        old_string: { type: "string", description: "Exact text to find." },
        new_string: { type: "string", description: "Replacement text." },
        replace_all: {
          type: "boolean",
          description: "Replace every occurrence instead of requiring a unique match.",
        },
      },
      required: ["path", "old_string", "new_string"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "GLOB",
    strict: false,
    description:
      'Find workspace files matching a glob pattern (e.g. "src/**/*.ts"). Returns workspace-relative paths.',
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern, e.g. **/*.ts or src/**/*.tsx." },
        path: { type: "string", description: "Optional workspace-relative directory to search in." },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "GREP",
    strict: false,
    description:
      'Search workspace files with a regular expression. Returns "path:line: text" matches. Use include to narrow files (e.g. "*.ts").',
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression to search for." },
        path: { type: "string", description: "Optional workspace-relative file or directory." },
        include: { type: "string", description: "Optional glob filter for file paths." },
        case_sensitive: { type: "boolean", description: "Match case sensitively (default false)." },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "LS",
    strict: false,
    description: "List files and directories in a workspace directory.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional workspace-relative directory (default workspace root)." },
      },
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "BASH",
    strict: false,
    description:
      "Run a shell command in the workspace. Use for builds, tests, package managers, and git; use READ/GREP/GLOB and EDIT/WRITE for file inspection and edits. Commands have a timeout and may require user approval.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "The bash command to execute." },
        purpose: { type: "string", description: "Short explanation of why the command is needed." },
      },
      required: ["command", "purpose"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "ASK_QUESTION",
    strict: false,
    description:
      "Ask the user concise clarifying questions when requirements are genuinely ambiguous and cannot be answered by inspecting the workspace.",
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          items: { type: "string" },
          description: "Specific, concise questions.",
        },
      },
      required: ["questions"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "CREATE_PLAN",
    strict: false,
    description:
      "Share a short implementation plan and wait for user approval before making non-trivial changes.",
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string", description: "One-line description of the overall goal." },
        plan: {
          type: "array",
          items: { type: "string" },
          description: "Ordered implementation steps.",
        },
      },
      required: ["summary", "plan"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "UPDATE_PLAN",
    strict: false,
    description:
      "Update the task plan shown to the user. Mark steps in_progress when starting them and done when finished; keep pending steps honest. Use after CREATE_PLAN is approved and while executing.",
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string", description: "Short description of the overall goal." },
        steps: {
          type: "array",
          description: "Current ordered steps with their status.",
          items: {
            type: "object",
            properties: {
              text: { type: "string", description: "Step description." },
              status: {
                type: "string",
                enum: ["pending", "in_progress", "done"],
                description: "Current step status.",
              },
            },
            required: ["text", "status"],
            additionalProperties: false,
          },
        },
      },
      required: ["steps"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "SAVE_MEMORY",
    strict: false,
    description:
      "Save a durable project fact or user preference for future sessions. Only save long-lived facts, not task-specific details.",
    parameters: {
      type: "object",
      properties: {
        fact: { type: "string", description: "Standalone durable fact to remember." },
      },
      required: ["fact"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "GET_MEMORY",
    strict: false,
    description: "Retrieve all saved durable facts for this project.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "DELETE_MEMORY",
    strict: false,
    description: "Delete an outdated or incorrect saved memory by its id.",
    parameters: {
      type: "object",
      properties: {
        memoryIdToDelete: { type: "string", description: "Id of the memory entry to delete." },
      },
      required: ["memoryIdToDelete"],
      additionalProperties: false,
    },
  },
];
