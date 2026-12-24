/**
 * CodePulse backend — the agent engine.
 *
 * The terminal UI lives in the sibling `tui/` package (OpenTUI + React), which
 * imports these modules directly. This file is the programmatic entry point.
 */

export { agentLoop } from "./agent-loop";
export { sessionManager } from "./manager/session.manager";
export { audioManager, voicePreflight } from "./manager/audio.manager";
export { initTelemetry, shutdownTelemetry } from "./telemetry";
export { projectRoot } from "./utils/tool.utils";
export {
  loadProjectConfig,
  loadProjectContext,
  loadCustomCommands,
  renderCustomCommand,
  resolvePermissionMode,
} from "./config";
export { loadPermissions, permissionsFile } from "./utils/permissions";
export type * from "./types";
