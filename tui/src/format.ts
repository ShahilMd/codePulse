/** Shorten a single-line string with an ellipsis so it cannot overflow a row. */
export function truncate(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;

  return max === 1 ? "…" : `${text.slice(0, max - 1)}…`;
}

/** Keep the end of a string visible (used for filter input while typing). */
export function truncateStart(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;

  return max === 1 ? "…" : `…${text.slice(text.length - max + 1)}`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Compact relative timestamp for session lists. */
export function timeAgo(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;

  return new Date(ts).toLocaleDateString();
}

/** Fluid modal width: fraction of the terminal, floored at a readable minimum. */
export function dialogWidth(width: number, fraction: number): number {
  return Math.max(24, Math.min(88, Math.max(48, Math.floor(width * fraction)), width - 2));
}
