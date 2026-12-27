import { type Surface, withholds } from "../../../data/capabilities.ts";
import { Anchored } from "../../../overlays/host/AnchorLayer.tsx";
import { usePrivacy } from "../../../overlays/settings/privacy.ts";
import { agentAnchorId } from "../../movement/anchorId.ts";
import styles from "./file-screen.module.css";
import { fileScreenLabel } from "./label.ts";

export interface FileScreenProps {
  /** The selected agent; nothing renders without one. */
  agentId: string | null;
  /** The agent's current file. Only its base name is shown, and nothing without one. */
  path: string | null | undefined;
  /** What the page is: a watch is not shown a path. */
  surface: Surface;
}

/**
 * The floating current-file screen above the selected agent's workstation. Plain text only: the
 * label is a React text node, never markup. Render it inside an `AnchorLayer`; at a lower priority
 * than the name tags, so a collision lifts the screen and never a tag.
 */
export function FileScreen({ agentId, path, surface }: FileScreenProps) {
  const privacy = usePrivacy();
  const label = fileScreenLabel(path);
  // A path is recorded text: under privacy and on a watch only that there is one.
  const shown = label !== null && withholds(surface, privacy) ? "file hidden" : label;
  if (agentId === null || shown === null) return null;
  return (
    <Anchored id="file-screen" anchorId={agentAnchorId(agentId)} priority={-1}>
      <div className={styles.screen} data-testid="file-screen">
        {shown}
      </div>
    </Anchored>
  );
}
