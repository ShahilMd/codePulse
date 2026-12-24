import { init, shutdown } from "neatlogs";

/**
 * Neatlogs tracing is optional: without NEATLOGS_API_KEY the TUI still runs.
 * Keeping init/shutdown here means only the backend package depends on neatlogs.
 */
export async function initTelemetry() {
  try {
    await init({ apiKey: process.env.NEATLOGS_API_KEY, workflowName: "codepulse" });
    return true;
  } catch {
    return false;
  }
}

export async function shutdownTelemetry() {
  try {
    await shutdown();
  } catch {
    // tracing is optional
  }
}
