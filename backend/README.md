# CodePulse (ai-agent-cli)

A terminal agent with a TUI front end. Models come from **OpenRouter's free tier** by default (plus direct OpenAI / Gemini if you set those keys).

## Setup

```bash
bun install
```

Put your keys in `backend/.env`:

```bash
OPEN_ROUTER_API_KEY=sk-or-...      # free OpenRouter models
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

## Run

```bash
cd tui
bun run dev        # or from backend/: bun run dev
```

On start CodePulse will:

1. show the CodePulse logo and fetch every **free, tool-capable** model from OpenRouter (falls back to a built-in list when offline)
2. let you pick a model with the arrow keys — type to filter, `enter` to confirm, `esc` to cancel
3. drop you straight into a fresh chat home screen

Use `/sessions` to resume a saved conversation, `/new` for a fresh one, and
`ctrl+p` for the command palette.

## Commands

| command | what it does |
| --- | --- |
| `/models` | pick a different model |
| `/model` | show the active model |
| `/new` | start a fresh session |
| `/sessions` | list saved sessions (title, time, turns) and resume one with its transcript replayed |
| `/rename <title>` | rename the current session |
| `/delete` | delete the current session (asks for confirmation) |
| `/export [path]` | export the session as markdown (default `.codepulse/exports/<id>.md`) |
| `/mode [ask\|auto\|readonly\|plan]` | show or set the permission mode |
| `/plan` | switch to inspect-only planning mode |
| `/permissions` | show the current mode and saved bash approvals |
| `/context` | show which project context files are loaded |
| `/clear` | wipe the current session history |
| `/voice` | dictate a message (see below) |
| `/help` | show the command list |
| `/quit` | exit |

Any markdown file in `.codepulse/commands/` becomes a slash command named after
the file (`fix.md` → `/fix`); the first `# heading` is its description and
`$ARGUMENTS` is replaced with the text typed after the command.

Press `ctrl+p` anywhere in the chat to open a filterable command palette, or
`/help` to see the same list. While a turn is running you get live streaming
markdown, a tool card per call (with status, exit code/duration, or failure),
a plan panel when the agent proposes/updates a plan, an approval dialog for
anything that touches your shell, and a token count when the turn finishes.

Press `esc` while a turn is running (and no dialog is open) to cancel it.
OpenRouter turns retry transient rate-limit/5xx errors with backoff and can try
another free model if the primary one stays unavailable.

## Permissions & safety

| mode | behavior |
| --- | --- |
| `ask` (default) | file tools work; safe read-only shell commands auto-approve, other shell commands prompt; destructive/catastrophic commands are refused |
| `auto` | reads, edits, and shell commands run without prompting; catastrophic commands are refused and destructive commands (`rm -rf`, `git reset --hard`, force-push, …) still ask |
| `readonly` | inspect-only: reads/searches and safe read-only shell commands run, writes/edits/memory changes are denied |
| `plan` | like `readonly`, for proposing a plan with `CREATE_PLAN` before switching to `/mode ask` |

- "Always allow (save for this project)" writes the exact command to
  `.codepulse/permissions.json`; `autoAllow` in config pre-approves commands too.
- Every tool call is appended to `.codepulse/audit.jsonl` (decision, ok,
  duration, exit code, summary) and the file tools refuse to rewrite
  `permissions.json`, `config.json`, or `audit.jsonl`.

## Project config & context

Create `.codepulse/config.json` in the workspace:

```json
{
  "permissionMode": "ask",
  "maxSteps": 20,
  "contextFiles": ["AGENTS.md", "CLAUDE.md", ".codepulse/context.md"],
  "autoAllow": ["bun test", "bun run typecheck"],
  "fallbackModels": ["openrouter/free"]
}
```

All fields are optional. `AGENTS.md`, `CLAUDE.md`, and `.codepulse/context.md`
are loaded into the system prompt by default (use `contextFiles` to change the
list). Invalid fields are ignored, and credential files are never loaded as
context.

Session metadata (titles, timestamps, provider/model, turns) is stored in
`backend/src/sessions.json` next to the existing `messages.json` history, so
the native conversation format is unchanged.

## Tools

| tool | purpose |
| --- | --- |
| `READ` | read workspace text files with numbered lines and `offset`/`limit` |
| `WRITE` | create or overwrite a workspace file (creates parent folders) |
| `EDIT` | replace an exact string in an existing file (`replace_all` optional) |
| `GLOB` | find workspace files matching a glob pattern |
| `GREP` | regex-search workspace files (`include` filter optional) |
| `LS` | list workspace directory contents |
| `BASH` | run a workspace shell command with timeout + process-group kill, exit code, and stdout/stderr capture |
| `ASK_QUESTION` | ask concise clarifying questions |
| `CREATE_PLAN` | propose a plan, show it in the plan panel, and wait for approval |
| `UPDATE_PLAN` | update the live plan panel with step statuses (`pending` / `in_progress` / `done`) |
| `SAVE_MEMORY` / `GET_MEMORY` / `DELETE_MEMORY` | manage durable project memories |

File paths are confined to the workspace (including symlink resolution), and
credential-like files (`.env`, keys, `.ssh`, etc. — except `.env.example`) are
blocked from tool access. CodePulse's own control files under `.codepulse/`
(`permissions.json`, `config.json`, `audit.jsonl`) cannot be modified by the
file tools. Simple read-only BASH commands are auto-approved; other commands
show an approval dialog with **Yes**, **Always allow (save for this project)**,
and **No**. The system prompt keeps the assistant focused on coding/workspace
requests and makes off-topic requests return a short refusal without tool
calls.

## Dictation (`/voice`)

`/voice` captures your microphone, streams it to a local Whisper server, and
sends the transcript as the prompt. Two things must be available:

1. **A recorder** — CodePulse picks the first one it finds on `PATH`:
   `parec` (PulseAudio, `sudo apt install pulseaudio-utils`) → `ffmpeg` →
   `arecord` → `sox`. All of them are asked for 16 kHz mono s16le PCM.
2. **The transcription server** on `localhost:8000`:

```bash
cd audio-to-speech
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python server.py     # first run downloads the whisper "base" model
```

If either is missing, `/voice` says exactly what to install or start instead of
throwing a stack trace.

## Layout

```
tui/                        OpenTUI + React terminal UI
  src/app.tsx               screens, state machine, slash commands
  src/history.ts            replays saved native history into chat entries
  src/components/           logo, picker, chat (+ plan panel), overlays
  src/env.ts                loads backend/.env explicitly
backend/src/
  index.ts                  programmatic entry (re-exports the engine)
  config.ts                 project config, context files, custom commands
  telemetry.ts              optional neatlogs bridge
  ai-providers/
    openrouter/             OpenRouter (chat-completions) integration
    openai/                 OpenAI responses integration
    gemini/                 Gemini integration
    multiProvider.ts        provider switch
    tool-definitions.ts     shared tool schemas (OpenAI/OpenRouter/Gemini)
  agent-loop.ts             tool loop + retries/fallback + plans + permissions
  manager/session.manager.ts  session history, metadata, export
  utils/
    file.utils.ts           sandboxed READ/WRITE/EDIT/GLOB/GREP/LS
    tool.utils.ts           hardened BASH + truncation + path exports
    command-safety.ts       read-only BASH auto-approval classifier
    permissions.ts          modes, persisted approvals, audit log
    ai.utils.ts             history compaction/summary helpers
    input.ts                readline prompts (used outside the TUI)
```
