import { loadEnv } from "./env";

// the API keys live in backend/.env, which Bun will not auto-load from here
loadEnv();

const { runTui } = await import("./app");

await runTui();
