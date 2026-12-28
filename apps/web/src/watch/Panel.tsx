import { useContext, useEffect, useReducer } from "react";
import { useData } from "../data/react.ts";
import type { DataStore } from "../data/store.ts";
import { ListSource } from "../overlays/agent-list/source.ts";
import { InteractiveRegion } from "../overlays/host/InteractiveRegion.tsx";
import { tinted } from "../overlays/miniature/faces.tsx";
import { useCardList, waited } from "../overlays/miniature/list.ts";
import styles from "./watch.module.css";

// M12.06: what is known of one agent, which is what its card says and no more. No tabs, nothing
// to answer and no row for what was not sent.

const KINDS = { session: "Session", subagent: "Helper" } as const;

export function Panel(props: { agentId: string; ownId: string; store: DataStore }) {
  const { agentId, ownId, store } = props;
  const words = useContext(ListSource);
  const { listed } = useCardList({
    store: words?.store ?? store,
    projects: words?.projects,
    connectionOf: words?.connectionOf,
    labels: words?.labels,
    selectedId: agentId,
    mode: "live",
    surface: "watch",
  });
  // The wait moves on.
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);
  const kind = useData((s) => s.state?.agents[ownId]?.kind, store);
  const now = (words?.store ?? store).now();
  // Cards that ask come first, so a person's first card is what they ask.
  const card = listed(now).find((one) => one.agentId === agentId);
  if (card === undefined) return null;
  const age = waited(card, now);
  const wait =
    card.request === undefined
      ? undefined
      : age === undefined
        ? "Waiting, time not known"
        : `Waiting ${age}`;
  return (
    <InteractiveRegion className={styles.panel}>
      <section data-testid="watch-panel" aria-label="Agent" style={tinted(card)}>
        <h2>
          <bdi>{card.name}</bdi>
          {card.mark !== undefined && <span> {card.mark}</span>}
        </h2>
        <p>
          {card.project !== undefined && <bdi>{card.project}</bdi>}
          {card.project !== undefined && card.rig !== undefined && " · "}
          {card.rig !== undefined && <bdi>{card.rig}</bdi>}
        </p>
        <p>{kind === "session" || kind === "subagent" ? KINDS[kind] : "Unknown kind"}</p>
        <p className={card.request === undefined ? undefined : styles.need}>{card.action}</p>
        {wait !== undefined && <p>{wait}</p>}
        {card.time !== undefined && <p>Started {card.time}</p>}
        {card.second.map((text) => (
          <p key={text}>{text}</p>
        ))}
      </section>
    </InteractiveRegion>
  );
}
