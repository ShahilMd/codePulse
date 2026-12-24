import { useTerminalDimensions } from "@opentui/react";
import { c } from "../theme";

/**
 * The CodePulse wordmark, drawn with OpenTUI's block font on wide terminals and
 * a compact fallback on narrow ones. Styled after OpenCode's home screen logo.
 */
export function Logo({ tagline = true }: { tagline?: boolean }) {
  const { width, height } = useTerminalDimensions();
  const font = width >= 88 && height >= 24 ? "block" : width >= 46 ? "tiny" : null;

  return (
    <box flexDirection="column" alignItems="center" gap={1}>
      {font ? (
        <ascii-font
          text="CodePulse"
          font={font}
          color={[c.primary, c.primaryDeep]}
          backgroundColor={c.bg}
        />
      ) : (
        <text>
          <b fg={c.primary}>◆ CodePulse</b>
        </text>
      )}

      {tagline ? (
        <text>
          <span fg={c.dim}>terminal coding agent</span>
          <span fg={c.faint}> · </span>
          <span fg={c.muted}>plan, edit, run</span>
        </text>
      ) : null}
    </box>
  );
}
