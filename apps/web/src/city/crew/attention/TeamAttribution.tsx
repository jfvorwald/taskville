import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import type { Group, Mesh } from "three";
import { type Surface, withholds } from "../../../data/capabilities.ts";
import { useData } from "../../../data/react.ts";
import type { DataStore } from "../../../data/store.ts";
import { usePrivacy } from "../../../overlays/settings/privacy.ts";
import { LabelSprite } from "../../agents/LabelSprite.tsx";
import { colorMaterial } from "../../agents/resources.ts";
import { viewerOf } from "../../agents/robot/robot.ts";
import type { AgentView } from "../../agents/types.ts";
import { BADGE_ASIDE, BADGE_BELOW_EMOTE_Y } from "../../attention/marks.ts";
import { useAttributedView } from "../strict-attribution/index.ts";
import { crewGeometries, placeDot } from "../subagents/resources.ts";
import { SIGNAL_HEX } from "../subagents/tint.ts";
import { crewAttribution, leadDotTargets } from "./attribution.ts";

// M5.10: what a team lead wears when someone on its team needs you (ARCHITECTURE 2.9, #120). The
// red state itself is the existing M4 mark on the attributed agent, and a subagent's parent dot
// is SubagentCrew's; this adds the lead's red dot for a stuck teammate and the "for: <teammate>"
// label when the attribution is indirect (split-pane, heuristic).

const REQUEST = SIGNAL_HEX.needs_you;

function LeadMarks({
  view,
  dot,
  label,
}: {
  view: AgentView;
  dot: boolean;
  label: string | undefined;
}) {
  const root = useRef<Group>(null);
  const mark = useRef<Mesh>(null);
  useFrame(({ camera }) => {
    const p = view.placement;
    root.current?.position.set(p.x, p.y, p.z);
    if (mark.current !== null) placeDot(mark.current, 0, 0, 1, viewerOf(camera));
  });
  return (
    <group ref={root}>
      {dot && (
        <mesh
          ref={mark}
          geometry={crewGeometries().dot}
          material={colorMaterial(REQUEST)}
          userData={{ needsYouDot: view.id }}
        />
      )}
      {label !== undefined && (
        <LabelSprite
          name={label}
          status="Guessed from text"
          y={BADGE_BELOW_EMOTE_Y}
          aside={BADGE_ASIDE}
          inverseScale={1}
        />
      )}
    </group>
  );
}

export function TeamAttribution({
  views,
  store,
  surface,
}: {
  views: readonly AgentView[];
  store: DataStore;
  surface: Surface;
}) {
  const state = useData((s) => s.state, store);
  const attention = useData((s) => s.attention, store);
  const withheld = withholds(surface, usePrivacy());
  const slice = useMemo(
    () => ({ agents: state?.agents ?? {}, teams: state?.teams ?? {}, attention }),
    [state, attention],
  );
  const attributed = useAttributedView(slice);
  const out = useMemo(
    () => (state === null ? undefined : crewAttribution(attributed)),
    [state, attributed],
  );
  if (out === undefined || state === null) return null;
  return (
    <>
      {views
        .filter((v) => v.kind === "lead")
        .map((v) => {
          // SubagentCrew dots a lead's own subagents; the lead's dot here is for the teammate side.
          const mates = leadDotTargets(out, state.agents, v.id);
          // The teammate's name is from a source's text.
          const said = out.forLabels[v.id]?.text;
          const label = said === undefined || !withheld ? said : "for: a teammate";
          return mates.length === 0 && label === undefined ? null : (
            <LeadMarks key={v.id} view={v} dot={mates.length > 0} label={label} />
          );
        })}
    </>
  );
}
