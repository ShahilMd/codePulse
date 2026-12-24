# CodePulse (ai-agent-cli)

A terminal AI coding agent that plans tasks, asks clarifying questions, runs bash commands, and edits code inside a sandboxed project workspace — with an interactive terminal UI (OpenTUI + React), pluggable providers, and persistent project memory.

## Features

- **Interactive TUI** — OpenCode-style home logo, model/session pickers, streaming markdown chat, tool/approval cards, slash commands, `ctrl+p` command palette, live token counts, and `esc` to cancel an in-flight turn
- **OpenRouter free models by default** — fetches every free, tool-capable model from OpenRouter at startup (plus direct OpenAI / Gemini if you set those keys), retries transient rate limits/5xx errors, and can fall back to another free model
- **Tool calling**
  - `READ`, `WRITE`, `EDIT`, `GLOB`, `GREP`, `LS` — sandboxed workspace file tools (number/offset reads, exact string edits, regex search, glob file discovery); paths outside the workspace, symlink escapes, and credential files are blocked
  - `BASH` — runs shell commands inside the workspace with a timeout, process-group cancellation, exit codes, combined output capture, and user approval; read-only inspection commands can be auto-approved
  - `ASK_QUESTION` — asks the user for clarification when something is unclear
  - `CREATE_PLAN` / `UPDATE_PLAN` — proposes a plan, waits for approval, and tracks a live plan panel with per-step status while executing
  - `SAVE_MEMORY` / `GET_MEMORY` / `DELETE_MEMORY` — store and manage durable project facts/user preferences for future sessions
- **Permission modes** — `/mode ask|auto|readonly|plan` controls autonomy (`/plan` switches to inspect-only planning); safe read-only shell commands are auto-approved, "always allow" answers persist per project in `.codepulse/permissions.json`, and every tool call is appended to `.codepulse/audit.jsonl`
- **Scope guardrails** — a concise general coding-assistant prompt; off-topic requests get a short refusal without tool calls to avoid wasted tokens/model exhaustion
- **Project context & config** — `.codepulse/config.json` tunes permission mode, step budget, context files, auto-approved commands, and fallback models; `AGENTS.md`, `CLAUDE.md`, and `.codepulse/context.md` are loaded into the prompt
- **Custom slash commands** — drop markdown files in `.codepulse/commands/*.md` to add `/name` commands (with `$ARGUMENTS` substitution) to the palette
- **Voice input** — `/voice` records from your microphone and transcribes through a local Whisper server (`audio-to-speech/`)
- **Session management** — conversation history persists across runs in each provider's native tool-call format, with automatic summarization plus recent-turn retention once a session grows too large; sessions get titles, timestamps, `/rename`, `/delete`, `/export` to markdown, and resumed sessions replay their transcript
- **Workspace sandbox** — file tools are restricted to a single project directory and cannot touch anything outside it; CodePulse's own control files (`permissions.json`, `config.json`, `audit.jsonl`) cannot be rewritten by file tools
- **Bundled template** — a Bun + React starter project (`template/`) the agent can scaffold into

## Project structure

```
ai-agent-cli/
├── backend/          # agent engine + providers
│   └── src/
│       ├── agent-loop.ts        # core loop: call model → run tools → retry/fallback → compact
│       ├── ai-providers/        # OpenRouter + OpenAI + Gemini integrations + shared tool schemas
│       ├── manager/             # session, memory, and audio managers
│       ├── prompts/             # system prompts
│       ├── utils/               # sandboxed file tools, hardened bash, summary helpers
│       ├── tools.ts             # tool implementations
│       └── index.ts             # programmatic entry point
├── tui/              # terminal UI (OpenTUI + React)
│   └── src/
│       ├── app.tsx              # screens + state machine + slash commands
│       └── components/          # Picker, Chat, overlays
├── audio-to-speech/  # local Whisper transcription server for /voice
└── template/         # Bun + React scaffold used as a starting project
```

## Setup

**Requirements:** [Bun](https://bun.sh)

```bash
cd backend && bun install
cd ../tui && bun install
```

Put your keys in `backend/.env` (the TUI loads this file automatically):

```bash
OPEN_ROUTER_API_KEY=sk-or-...      # OpenRouter free models
# optional direct providers
OPENAI_API_KEY=sk-...
GEMINI_API_KEY=...
# optional: pin the fallback model
OPENROUTER_DEFAULT_MODEL=openrouter/free
# optional harness tuning
# CODEPULSE_BASH_TIMEOUT_MS=120000
# CODEPULSE_AUTO_ALLOW_READONLY=0   # disable auto-approval of safe read-only BASH commands
# CODEPULSE_MAX_STEPS=20
# CODEPULSE_PERMISSION_MODE=ask     # ask | auto | readonly | plan
```

## Usage

```bash
cd tui
bun run dev
```

`cd backend && bun run dev` launches the same TUI. See [`backend/README.md`](backend/README.md) for commands, `/voice` setup, and architecture notes.

## Status

Early-stage / work in progress. Expect rough edges.

## License

Not yet specified.
