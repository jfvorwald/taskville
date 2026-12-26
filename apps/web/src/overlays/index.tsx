import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useSoundscape } from "../audio/index.ts";
import { fileScreenOverlay } from "../city/crew/file-screen/ConnectedFileScreen.tsx";
import { fileScreenStore } from "../city/crew/file-screen/fileScreenStore.ts";
import { cameraControlsOverlay, useSelection } from "../city/interaction/index.ts";
import { selectionStore } from "../city/interaction/selection.ts";
import { AgentLabels, agentLabelsOverlay, countsSelector } from "../city/movement/index.ts";
import type { Attention } from "../data/domain.ts";
import { compareTimestamps } from "../data/domain.ts";
import { projectSelection, selectProject, useCurrentProjectId } from "../data/project.ts";
import { useData, useDataSync } from "../data/react.ts";
import { type DataStore, dataStore } from "../data/store.ts";
import { useHistoryPresentation } from "../history/ui/HistoryProvider.tsx";
import {
  PresentedSidebar,
  presentedActionCardOverlay,
  presentedAgentListOverlay,
  presentedAgentPanelOverlay,
  presentedBubblesOverlay,
  useRecordedTarget,
} from "../history/ui/PresentedSidebar.tsx";
import type { CityPreview } from "../wiring/cityPreview.ts";
import { themedSettingsOverlay } from "../wiring/index.ts";
import { ACTION_CARD_ID, useCardTarget } from "./action-card/index.ts";
import { holding } from "./action-card/target.ts";
import { DrawerHost, drawer } from "./agent-list/drawer.ts";
import { ListSource } from "./agent-list/source.ts";
import type { CostSource } from "./agent-panel/cost/index.ts";
import { currentFile } from "./agent-panel/shell/facts.ts";
import { AGENT_PANEL_ID } from "./agent-panel/shell/index.ts";
import { Bubbles, bubblesOverlay } from "./bubbles/Bubbles.tsx";
import { attentionStore, useAttentionFeed, useAttentionReady } from "./header/attentionSync.ts";
import { CountsHeader } from "./header/CountsHeader.tsx";
import { useSize } from "./header/desktop.ts";
import {
  countsHeaderOverlay,
  useAttentionSync,
  useAttentionTabTitle,
  useDesktopNotifications,
} from "./header/index.ts";
import { RecentLine } from "./header/RecentLine.tsx";
import { Shortcuts, type Waiting } from "./header/Shortcuts.tsx";
import { useHeaderSlot } from "./header/slots.ts";
import {
  createOverlayRegistry,
  type OverlayDefinition,
  OverlayHost,
  type OverlayProps,
  type OverlaySelectors,
  worldAnchors,
} from "./host/index.ts";
import type { RenderOverlay } from "./host/OverlayHost.tsx";
import { CityCounts } from "./miniature/counts.tsx";
import { drawing } from "./miniature/drawing.ts";
import { Reading } from "./miniature/Reading.tsx";
import { SheetClose } from "./miniature/SheetClose.tsx";
import styles from "./overlays.module.css";
import {
  SETTINGS_OVERLAY_ID,
  SettingsOpenContext,
  SettingsToggle,
  useKeepToggleFocus,
} from "./settings/index.ts";

/** Drawn by the root, which knows the projects (see `render`). */
const recentLineOverlay: OverlayDefinition = {
  id: "recent-line",
  slot: "timeline",
  modes: ["live"],
  Component: () => null,
};

/**
 * Every bundled overlay. A later ticket adds its definition here (one import, one array entry)
 * and, to show it, its id to `ENABLED` until presets (Ambient, Operations, History) own that.
 */
const registry = createOverlayRegistry([
  countsHeaderOverlay,
  agentLabelsOverlay,
  fileScreenOverlay,
  cameraControlsOverlay,
  themedSettingsOverlay,
  presentedAgentListOverlay,
  recentLineOverlay,
  presentedBubblesOverlay,
  presentedAgentPanelOverlay,
  presentedActionCardOverlay,
]);
const ENABLED = [
  "counts-header",
  "agent-labels",
  "file-screen",
  "camera-controls",
  "settings-panel",
  "agent-list",
  "recent-line",
  "bubbles",
  AGENT_PANEL_ID,
  ACTION_CARD_ID,
];

const noIntent = () => {};

/** For an agent ID that more than one project may hold: the engine is not asked (M11.22). */
const noCost: CostSource = async () => undefined;

const noSubscription = () => () => {};

function localStorageOrNull(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The file screen is drawn in the city, so for the preview it reads the city's agents (M11.22). */
function CityFileScreen({ store }: { store: DataStore }) {
  const { selectedId } = useSelection();
  const agents = useData((s) => s.state?.agents, store);
  const toolCalls = useData((s) => s.state?.toolCalls, store);
  const agentId =
    selectedId !== null && agents !== undefined && Object.hasOwn(agents, selectedId)
      ? selectedId
      : null;
  const path = agentId !== null && toolCalls ? currentFile(agentId, toolCalls) : null;
  useEffect(() => {
    fileScreenStore.set({ agentId, path });
    return () => fileScreenStore.set({ agentId: null, path: null });
  }, [agentId, path]);
  return null;
}

/** History is drawn into the header by its owner; the header leaves it the room it takes. */
const historyBar = (root: HTMLElement): HTMLElement | null =>
  root.parentElement?.querySelector('button[aria-label="History"]')?.parentElement ?? null;

/** Reserve space for the complete header and, when shown, the floating Settings row. */
function placeSidebar(root: HTMLDivElement) {
  const header = root.querySelector<HTMLElement>('[data-slot="header"]');
  if (!header) return;
  const history = historyBar(root);
  // A History bar that wraps keeps only its button in the header's row; the rest stands under it.
  const wrapped = history !== null && getComputedStyle(history).flexWrap === "wrap";
  if (history) {
    const inRow = wrapped ? history.querySelector<HTMLElement>(":scope > button") : history;
    root.style.setProperty("--tv-history-width", `${inRow?.offsetWidth ?? 0}px`);
  }
  // Under the desktop size a recording's row stands under what the header holds under its first
  // row.
  const held = header.querySelector<HTMLElement>("[data-header-under]");
  root.style.setProperty("--tv-under", `${held?.offsetHeight ?? 0}px`);
  const floating = root.querySelector<HTMLElement>("[data-settings-floating]");
  const { bottom } = header.getBoundingClientRect();
  const toggleTop = bottom - root.getBoundingClientRect().top + 8;
  // At desktop size the floating button stands in the header's own row and takes no room below.
  const below = floating !== null && floating.getBoundingClientRect().top >= bottom;
  const under = wrapped
    ? history.getBoundingClientRect().bottom - root.getBoundingClientRect().top + 8
    : 0;
  const sidebarTop = Math.max(64, under, toggleTop + (below ? floating.offsetHeight + 8 : 0));
  root.style.setProperty("--tv-floating-settings-top", `${toggleTop}px`);
  root.style.setProperty("--tv-sidebar-top", `${sidebarTop}px`);
}

/**
 * The DOM layer over the canvas: the overlay host plus the paired badge. `pointer-events: none`
 * on the layer lets the canvas keep the pointer; an overlay that needs it uses InteractiveRegion.
 */
export function OverlayRoot({
  store = dataStore,
  mode = "live",
  preview = null,
}: {
  store?: DataStore;
  mode?: "live" | "history";
  /** The all-project city, which holds the one subscription and keeps the selection (M11.22). */
  preview?: CityPreview | null;
}) {
  const selectors: OverlaySelectors = useMemo(() => ({ counts: countsSelector(store) }), [store]);
  const projectId = useCurrentProjectId();
  useDataSync(projectId, dataStore, preview === null);
  // The selected agent belongs to the project that was shown; it is not in the next one.
  useEffect(() => {
    if (preview !== null) return;
    return projectSelection.subscribe((state, before) => {
      if (state.projectId !== before.projectId) selectionStore.select(null);
    });
  }, [preview]);
  useAttentionSync(attentionStore, preview === null);
  // These subscriptions also invalidate geometry before paint when header content changes.
  useAttentionFeed();
  useAttentionReady();
  useAttentionTabTitle();
  useDesktopNotifications();
  useSoundscape();
  const connection = useData((s) => s.connection);
  const selection = useSelection();
  const agents = useData((s) => s.state?.agents, store);
  // A numbered card asks for one request of the agent, in that agent's project's IDs.
  const asked = useSyncExternalStore(selectionStore.subscribe, selectionStore.getRequest);
  const askedOwner =
    mode === "history" || selection.selectedId === null
      ? projectId
      : (preview?.ref(selection.selectedId)?.projectId ?? projectId);
  const selectedAgent =
    selection.selectedId !== null &&
    agents !== undefined &&
    Object.hasOwn(agents, selection.selectedId);
  // The live card is asked of the app's own store only, so it keeps its final request across a
  // recording and replay facts never become the remembered target.
  const liveTarget = useCardTarget(
    preview?.scene ?? dataStore,
    preview !== null && mode === "history" && selection.selectedId !== null
      ? preview.sceneId(projectId, selection.selectedId)
      : selection.selectedId,
    asked === undefined || preview === null ? asked : preview.sceneId(askedOwner, asked),
  );
  const liveCard = liveTarget !== null;
  const recordedTarget = useRecordedTarget(store, mode, selection.selectedId, asked);
  // Settings opened on purpose takes the single sidebar. Otherwise needs-you takes it ahead of the
  // selected agent, and settings shows when neither applies. A request that arrives behind open
  // settings is still counted by the header.
  const cardOpen = mode === "history" ? (recordedTarget ?? null) !== null : liveCard;
  // Held here because the panel unmounts whenever the sidebar shows something else.
  const settingsOpen = useState(false);
  const sidebar = settingsOpen[0]
    ? SETTINGS_OVERLAY_ID
    : cardOpen
      ? ACTION_CARD_ID
      : selectedAgent
        ? AGENT_PANEL_ID
        : SETTINGS_OVERLAY_ID;
  useKeepToggleFocus(settingsOpen[0], sidebar);
  // Settings and the list each stand over the other's room: opening one closes the other, so that
  // Escape takes what is on top.
  const setSettingsOpen = settingsOpen[1];
  const settingsShown = settingsOpen[0];
  useEffect(() => {
    if (settingsShown) drawer.set(false);
  }, [settingsShown]);
  useEffect(
    () =>
      drawer.subscribe(() => {
        if (drawer.getSnapshot()) setSettingsOpen(false);
      }),
    [],
  );
  const layer = useRef<HTMLDivElement>(null);
  // History is drawn into the header, after the header is there.
  const historySlot = useHeaderSlot("history");
  useLayoutEffect(() => {
    if (layer.current) placeSidebar(layer.current);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the History bar moves with its place.
  useLayoutEffect(() => {
    const root = layer.current;
    const header = root?.querySelector<HTMLElement>('[data-slot="header"]');
    if (!root || !header) return;
    const floating =
      sidebar === SETTINGS_OVERLAY_ID
        ? null
        : root.querySelector<HTMLElement>("[data-settings-floating]");
    const observer = new ResizeObserver(() => placeSidebar(root));
    observer.observe(header);
    observer.observe(root);
    const history = historyBar(root);
    if (history) observer.observe(history);
    if (floating) observer.observe(floating);
    return () => observer.disconnect();
  }, [sidebar, historySlot]);

  // In the city an agent is picked among every project's. The card and panel are given that
  // project's own store and IDs, so what they ask and send goes to the project that owns it.
  const live = mode === "live";
  const picked =
    live && selection.selectedId !== null ? preview?.ref(selection.selectedId) : undefined;
  const owner = picked?.projectId ?? projectId;
  const ownId = live ? (picked?.id ?? null) : selection.selectedId;
  const sole = useSyncExternalStore(
    preview?.subscribe ?? noSubscription,
    () => preview !== null && ownId !== null && preview.sole(owner, ownId),
  );
  // The cards read the drawn store beside the label rows, and in the city every project's words.
  const cards = (props: OverlayProps) => (
    <AgentLabels
      {...props}
      store={store}
      projects={live ? preview?.projects : undefined}
      connectionOf={
        live && preview !== null ? (id) => preview.project(id).getState().connection : undefined
      }
    />
  );
  // "N need you" opens whoever has waited longest, in whichever project that is.
  const history = useHistoryPresentation();
  // What is live, also while a recording is shown.
  const liveStore = preview?.scene ?? (mode === "live" ? store : dataStore);
  const openLive = (of: string, agentId: string, requestId: string) => {
    // A live request is answered live.
    if (mode === "history") history.exit();
    if (of !== projectSelection.getState().projectId) selectProject(of);
    const agent = preview === null ? agentId : preview.sceneId(of, agentId);
    selectionStore.select(agent, requestId);
  };
  const waiting = (): Waiting[] => {
    const { feed, ready } = attentionStore.getState();
    const own = liveStore.getState();
    // The city's own records are in its IDs, told back into the project's before they are used.
    const plain = (record: Attention) => {
      const agent = preview?.ref(record.agentId);
      const request =
        record.requestId === undefined ? undefined : preview?.ref(record.requestId)?.id;
      return {
        of: agent?.projectId ?? own.projectId ?? projectId,
        record: {
          ...record,
          agentId: agent?.id ?? record.agentId,
          requestId: request ?? record.requestId,
        },
      };
    };
    return (
      ready
        ? Object.values(feed).flatMap((p) =>
            p.attention.map((record) => ({ of: p.projectId, record })),
          )
        : own.attention.map(plain)
    )
      .flatMap(({ of, record }) =>
        record.level === "needs_you" && record.requestId !== undefined
          ? [
              {
                of,
                agentId: record.agentId,
                requestId: record.requestId,
                since: record.since,
                guessed: record.heuristic,
              },
            ]
          : [],
      )
      .sort((a, b) => compareTimestamps(a.since, b.since));
  };
  const openOldest = () => {
    const oldest = waiting()[0];
    if (oldest === undefined) return;
    // As the keys do: the card takes the place of the settings and the list.
    setSettingsOpen(false);
    drawer.set(false);
    openLive(oldest.of, oldest.agentId, oldest.requestId);
  };
  // The open card's request as it is now: a notice becomes the bridge's request under the card, and
  // a recording can show the notice still.
  const shown = () => {
    const target = live ? (preview?.plain(liveTarget) ?? liveTarget) : recordedTarget;
    const id = target?.requestId ?? asked;
    const now = (preview?.project(owner) ?? dataStore).getState().state?.requests;
    return id === undefined || now === undefined ? id : holding(now, id);
  };
  const closeSheet = useCallback(() => selectionStore.select(null), []);
  // Under the desktop size, and wherever the city cannot be drawn, the cards are a list or two
  // slots under it, with the foot's line among them.
  const size = useSize();
  const drawable = useSyncExternalStore(drawing.subscribe, drawing.getSnapshot);
  const listing = size !== "desktop" || !drawable;
  // The cards' words, for whatever else opens or lists them.
  const words = {
    store,
    projects: live ? preview?.projects : undefined,
    connectionOf:
      live && preview !== null
        ? (id: string) => preview.project(id).getState().connection
        : undefined,
  };
  // The foot's line reads the same projects as the cards.
  const recent = (
    <RecentLine
      store={store}
      projects={live ? preview?.projects : undefined}
      replay={mode === "history"}
      everySize={listing}
    />
  );
  const shared = (id: string, props: OverlayProps): ReactNode | undefined => {
    // A quip is optional (design "Silent trouble", the last line): under the desktop size the
    // city is too short to hold one clear of its people and controls, so none is said there.
    if (id === bubblesOverlay.id && listing) return false;
    if (id === agentLabelsOverlay.id && listing) {
      const reading = (
        <Reading
          size={size === "compact" ? "compact" : "reading"}
          alone={!drawable}
          store={store}
          projects={live ? preview?.projects : undefined}
          connectionOf={
            live && preview !== null
              ? (projectId) => preview.project(projectId).getState().connection
              : undefined
          }
          selection={selection}
          mode={mode}
          recent={recent}
        />
      );
      return (
        <>
          {drawable && <CityCounts anchors={props.anchors} />}
          {reading}
        </>
      );
    }
    if (id === agentLabelsOverlay.id) return cards(props);
    if (id === countsHeaderOverlay.id) {
      // The preview's city holds every project; a recording is of one.
      const everyProject = preview !== null && live;
      return (
        <CountsHeader
          {...props}
          onOldest={openOldest}
          small={size !== "desktop"}
          liveStore={liveStore}
          everyProject={everyProject}
        />
      );
    }
    if (id === recentLineOverlay.id) return listing ? null : recent;
    return undefined;
  };
  // What is open carries its own way out, at every size.
  const closable = (id: string, sheet: ReactNode) =>
    id === ACTION_CARD_ID || id === AGENT_PANEL_ID ? (
      <>
        <SheetClose onClose={closeSheet} />
        {sheet}
      </>
    ) : (
      sheet
    );
  // A quip is seeded from the IDs the project records, so that History says it again (M11.18).
  const seedOf = useCallback(
    (agentId: string, eventId: string) => ({
      agentId: preview?.ref(agentId)?.id ?? agentId,
      eventId: preview?.ref(eventId)?.id ?? eventId,
    }),
    [preview],
  );
  let render: RenderOverlay = (id, Overlay, props) =>
    shared(id, props) ?? closable(id, <Overlay {...props} />);
  if (preview !== null) {
    const ownSelection = live
      ? {
          selectedId: ownId,
          select: (id: string | null) =>
            selection.select(id === null ? null : preview.sceneId(owner, id)),
        }
      : selection;
    render = (id, Overlay, props) => {
      const own = shared(id, props);
      if (own !== undefined) return own;
      if (id === bubblesOverlay.id && live) {
        return <Bubbles {...props} store={store} seedOf={seedOf} />;
      }
      if (id === fileScreenOverlay.id) return <CityFileScreen store={preview.scene} />;
      if (id !== ACTION_CARD_ID && id !== AGENT_PANEL_ID) return <Overlay {...props} />;
      // PresentedAgentPanel hands these on to AgentPanel.
      const forPanel =
        id === AGENT_PANEL_ID
          ? {
              costSource: sole ? undefined : noCost,
              ...(live ? { feedFocus: preview.feedFocus(owner) } : {}),
            }
          : {};
      return closable(
        id,
        <PresentedSidebar
          key={owner}
          store={live ? preview.project(owner) : store}
          recordedTarget={recordedTarget}
          liveTarget={preview.plain(liveTarget)}
        >
          <Overlay {...props} {...forPanel} selection={ownSelection} />
        </PresentedSidebar>,
      );
    };
  }

  const storage = useMemo(localStorageOrNull, []);
  return (
    <div
      ref={layer}
      className={drawable ? styles.layer : `${styles.layer} ${styles.undrawn}`}
      data-testid="overlay-root"
    >
      <DrawerHost.Provider value={true}>
        <SettingsOpenContext.Provider value={settingsOpen}>
          <PresentedSidebar store={store} recordedTarget={recordedTarget} liveTarget={liveTarget}>
            <ListSource.Provider value={words}>
              <OverlayHost
                registry={registry}
                enabled={ENABLED}
                sidebar={sidebar}
                sidebarFirst={sidebar === SETTINGS_OVERLAY_ID}
                mode={mode}
                selectors={selectors}
                selection={selection}
                anchors={worldAnchors}
                runIntent={noIntent}
                storage={storage}
                render={render}
              />
            </ListSource.Provider>
          </PresentedSidebar>
          {sidebar === SETTINGS_OVERLAY_ID ? null : <SettingsToggle />}
          <Shortcuts
            {...words}
            selectedId={selection.selectedId}
            mode={mode}
            waiting={waiting}
            openLive={openLive}
            // A recording's IDs are its project's own, which another project may repeat.
            shown={shown}
            current={(agentId) => (live ? preview?.ref(agentId)?.projectId : projectId)}
          />
        </SettingsOpenContext.Provider>
      </DrawerHost.Provider>
      <p className={styles.badge}>
        {connection === "stale" ? "Taskville · stale" : "Taskville · paired"}
      </p>
    </div>
  );
}
