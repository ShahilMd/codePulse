import type { KeyEvent } from "@opentui/core";

/** Printable characters only — escape sequences (arrows, enter, …) are excluded. */
export function isPrintableKey(key: KeyEvent): boolean {
  if (key.ctrl || key.meta) return false;
  return /^[\x20-\x7e]+$/.test(key.sequence);
}
