import {
  type ReactNode,
  useCallback,
  useContext,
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
import type { LabelStore } from "../city/movement/labels.ts";
import type { Surface } from "../data/capabilities.ts";
import type { Attention } from "../data/domain.ts";
import { compareTimestamps } from "../data/domain.ts";
import {
  projectSelection,
  selectProject,
  useCurrentProjectId,
  useProjectFilter,
} from "../data/project.ts";
import { useData } from "../data/react.ts";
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
import { useOptionalSession } from "../pairing/session.tsx";
import { themedSettingsOverlay } from "../wiring/index.ts";
import type { LiveCity } from "../wiring/liveCity.ts";
import { ACTION_CARD_ID, useCardTarget } from "./action-card/index.ts";
import { holding } from "./action-card/target.ts";
import { DrawerHost, drawer } from "./agent-list/drawer.ts";
import { ListSource } from "./agent-list/source.ts";
import type { CostSource } from "./agent-panel/cost/index.ts";
import { currentFile } from "./agent-panel/shell/facts.ts";
import { AGENT_PANEL_ID } from "./agent-panel/shell/index.ts";
import { Bubbles, bubblesOverlay } from "./bubbles/Bubbles.tsx";
import { asksYou, needingYou } from "./header/attention.ts";
import {
  attentionStore,
  useAttentionFeed,
  useAttentionReady,
  useStrictAttribution,
} from "./header/attentionSync.ts";
import { CountsHeader } from "./header/CountsHeader.tsx";
import { EngineStream } from "./header/DesktopHeader.tsx";
import { useSize } from "./header/desktop.ts";
import {
  countsHeaderOverlay,
  type NotificationTarget,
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
import { Covered } from "./miniature/covered.ts";
import { drawing } from "./miniature/drawing.ts";
import { Reading } from "./miniature/Reading.tsx";
import { SheetClose } from "./miniature/SheetClose.tsx";
import styles from "./overlays.module.css";
import { Page } from "./page.ts";
import {
  SETTINGS_OVERLAY_ID,
  SettingsOpenContext,
  SettingsToggle,
  useKeepToggleFocus,
} from "./settings/index.ts";
import { getSettingsStore } from "./settings/store.ts";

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

const REQUEST_CLOSED = "That request is already closed.";

/** The header's counts of what `store` holds, its needs-you by the viewer's strictness. */
function attributedCounts(store: DataStore): OverlaySelectors["counts"] {
  const recorded = countsSelector(store);
  const settings = getSettingsStore();
  let value = recorded.getSnapshot();
  return {
    subscribe(listener) {
      const offStore = recorded.subscribe(listener);
      const offSettings = settings.subscribe(listener);
      return () => {
        offStore();
        offSettings();
      };
    },
    getSnapshot() {
      const { active, needsYou: all } = recorded.getSnapshot();
      const strict = settings.getSnapshot().strictAttribution;
      const needsYou = strict ? needingYou(store.getState().attention, true) : all;
      if (active !== value.active || needsYou !== value.needsYou) value = { active, needsYou };
      return value;
    },
  };
}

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

/** The file screen is drawn in the city, so it reads the city's agents (M11.22). */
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
  surface,
  city = null,
  everyone,
}: {
  /** What is drawn: the city's limited view of it live, a recording's store in History. */
  store?: DataStore;
  mode?: "live" | "history";
  /** What the page is shown on; said by `App`, never assumed here. */
  surface: Surface;
  /**
   * The live city of every project, which holds the one subscription and keeps the selection. A
   * layer without it shows `store` as it is and asks the engine for nothing.
   */
  city?: LiveCity | null;
  /** The list's rows where the city shows less than the list holds (a filter is on). */
  everyone?: LabelStore | undefined;
}) {
  const live = mode === "live";
  /** What a page fed by another source says of itself; such a page has no pairing. */
  const page = useContext(Page);
  const paired = useOptionalSession() !== null;
  // The list and the counts hold every project, whatever the filter draws.
  const whole = live && city !== null ? city.scene : store;
  const selectors: OverlaySelectors = useMemo(() => ({ counts: attributedCounts(whole) }), [whole]);
  const projectId = useCurrentProjectId();
  const filter = useProjectFilter();
  // These subscriptions also invalidate geometry before paint when header content changes.
  useAttentionFeed();
  useAttentionReady();
  useAttentionTabTitle(undefined, page?.name);
  useSoundscape();
  const connection = useData((s) => s.connection);
  // The engine's own stream, which one project's view can be behind.
  const engine = useData((s) => s.connection, city?.scene ?? store);
  const selection = useSelection();
  const agents = useData((s) => s.state?.agents, store);
  // A numbered card asks for one request of the agent, in that agent's project's IDs.
  const asked = useSyncExternalStore(selectionStore.subscribe, selectionStore.getRequest);
  const askedOwner =
    mode === "history" || selection.selectedId === null
      ? projectId
      : (city?.ref(selection.selectedId)?.projectId ?? projectId);
  // A notification whose request had closed: that person's panel, and no request of theirs chosen,
  // remembered or picked until the viewer chooses one or goes elsewhere.
  const [closedFor, setClosedFor] = useState<string | null>(null);
  useEffect(() => {
    if (closedFor === null) return;
    return selectionStore.subscribe(() => {
      const moved = selectionStore.getSnapshot() !== closedFor;
      if (moved || selectionStore.getRequest() !== undefined) setClosedFor(null);
    });
  }, [closedFor]);
  const closed = closedFor !== null && selection.selectedId === closedFor;
  /** Whose request the sidebar may take: nobody's, after a closed one was clicked. */
  const askingId = closed ? null : selection.selectedId;
  const selectedAgent =
    selection.selectedId !== null &&
    agents !== undefined &&
    Object.hasOwn(agents, selection.selectedId);
  // The live card is asked of the app's own store only, so it keeps its final request across a
  // recording and replay facts never become the remembered target.
  const liveTarget = useCardTarget(
    city?.scene ?? dataStore,
    city !== null && mode === "history" && askingId !== null
      ? city.sceneId(projectId, askingId)
      : askingId,
    asked === undefined || city === null ? asked : city.sceneId(askedOwner, asked),
  );
  const liveCard = liveTarget !== null;
  const recordedTarget = useRecordedTarget(store, mode, askingId, asked);
  // Settings opened on purpose takes the single sidebar. Otherwise needs-you takes it ahead of the
  // selected agent, and settings shows when neither applies. A request that arrives behind open
  // settings is still counted by the header.
  const cardOpen =
    page === undefined && (mode === "history" ? (recordedTarget ?? null) !== null : liveCard);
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
  const picked =
    live && selection.selectedId !== null ? city?.ref(selection.selectedId) : undefined;
  const owner = picked?.projectId ?? projectId;
  const ownId = live ? (picked?.id ?? null) : selection.selectedId;
  const sole = useSyncExternalStore(
    city?.subscribe ?? noSubscription,
    () => city !== null && ownId !== null && city.sole(owner, ownId),
  );
  // The cards read the drawn store beside the label rows, and in the city every project's words.
  const cards = (props: OverlayProps) => (
    <AgentLabels
      {...props}
      store={store}
      projects={live ? city?.projects : undefined}
      connectionOf={
        live && city !== null ? (id) => city.project(id).getState().connection : undefined
      }
    />
  );
  // The header's counts are of every project, so one behind makes them partial.
  const partial = useSyncExternalStore(
    city?.subscribe ?? noSubscription,
    () => city?.behind() ?? false,
  );
  // How old the picture is while the engine is offline.
  const contactAt = useSyncExternalStore(city?.subscribe ?? noSubscription, () =>
    city?.lastContact(),
  );
  // "N need you" opens whoever has waited longest, in whichever project that is.
  const history = useHistoryPresentation();
  // What is live, also while a recording is shown.
  const liveStore = city?.scene ?? (live ? store : dataStore);
  const strict = useStrictAttribution();
  const openLive = (of: string, agentId: string, requestId?: string) => {
    // A live request is answered live.
    if (mode === "history") history.exit();
    else history.stayLive();
    if (of !== projectSelection.getState().projectId) selectProject(of);
    const agent = city === null ? agentId : city.sceneId(of, agentId);
    selectionStore.select(agent, requestId);
    return agent;
  };
  const notified = ({ projectId: of, agentId, requestId }: NotificationTarget) => {
    // What was asked for takes the sidebar, or the reading area.
    setSettingsOpen(false);
    drawer.set(false);
    // A request asked for earlier is not asked for again by opening the same person.
    if (requestId === undefined) selectionStore.select(null);
    const agent = openLive(of, agentId, requestId);
    setClosedFor(requestId === undefined ? agent : null);
  };
  useDesktopNotifications(undefined, notified, {
    stateOf: (of) => (city?.project(of) ?? dataStore).getState().state,
    untold: page !== undefined,
  });
  const waiting = (): Waiting[] => {
    const { feed, ready } = attentionStore.getState();
    const own = liveStore.getState();
    // The city's own records are in its IDs, told back into the project's before they are used.
    const plain = (record: Attention) => {
      const agent = city?.ref(record.agentId);
      const request = record.requestId === undefined ? undefined : city?.ref(record.requestId)?.id;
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
        asksYou(record, strict) && record.requestId !== undefined
          ? [{ of, agentId: record.agentId, requestId: record.requestId, since: record.since }]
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
    const target = live ? (city?.plain(liveTarget) ?? liveTarget) : recordedTarget;
    const id = target?.requestId ?? asked;
    const now = (city?.project(owner) ?? dataStore).getState().state?.requests;
    return id === undefined || now === undefined ? id : holding(now, id);
  };
  const closeSheet = useCallback(() => selectionStore.select(null), []);
  // Under the desktop size, and wherever the city cannot be drawn, the cards are a list or two
  // slots under it, with the foot's line among them.
  const size = useSize();
  const drawable = useSyncExternalStore(drawing.subscribe, drawing.getSnapshot);
  const listing = size !== "desktop" || !drawable;
  // The cards' words, for whatever else opens or lists them: everyone, whatever is drawn.
  const words = {
    surface,
    store: whole,
    projects: live ? city?.projects : undefined,
    connectionOf:
      live && city !== null ? (id: string) => city.project(id).getState().connection : undefined,
    labels: everyone,
    listed: city?.projects,
  };
  // The foot's line reads the same projects as the cards. A fed page says its own instead.
  const recent =
    page === undefined ? (
      <RecentLine
        store={store}
        projects={live ? city?.projects : undefined}
        replay={mode === "history"}
        everySize={listing}
        only={live ? filter : null}
        surface={surface}
      />
    ) : (
      <page.Foot />
    );
  const shared = (id: string, props: OverlayProps): ReactNode | undefined => {
    // A quip is optional (design "Silent trouble", the last line): under the desktop size the
    // city is too short to hold one clear of its people and controls, so none is said there.
    if (id === bubblesOverlay.id && listing) return false;
    if (id === agentLabelsOverlay.id && listing) {
      return (
        <Reading
          size={size === "compact" ? "compact" : "reading"}
          alone={!drawable}
          store={store}
          projects={live ? city?.projects : undefined}
          connectionOf={
            live && city !== null
              ? (projectId) => city.project(projectId).getState().connection
              : undefined
          }
          selection={selection}
          anchors={props.anchors}
          mode={mode}
          surface={surface}
          recent={recent}
          settingsOpen={settingsShown}
        />
      );
    }
    if (id === agentLabelsOverlay.id) return cards(props);
    if (id === countsHeaderOverlay.id) {
      // The live city holds every project; a recording is of one.
      const everyProject = city !== null && live;
      return (
        <EngineStream.Provider value={city === null ? undefined : engine}>
          <CountsHeader
            {...props}
            onOldest={openOldest}
            small={size !== "desktop"}
            liveStore={liveStore}
            everyProject={everyProject}
            partial={partial}
            contactAt={live ? contactAt : undefined}
            city={city !== null}
          />
        </EngineStream.Provider>
      );
    }
    if (id === recentLineOverlay.id) return listing ? null : recent;
    return undefined;
  };
  // What is open carries its own way out, at every size.
  const notice = closed && sidebar === AGENT_PANEL_ID ? { notice: REQUEST_CLOSED } : undefined;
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
      agentId: city?.ref(agentId)?.id ?? agentId,
      eventId: city?.ref(eventId)?.id ?? eventId,
    }),
    [city],
  );
  let render: RenderOverlay = (id, Overlay, props) =>
    shared(id, props) ??
    closable(id, <Overlay {...props} {...(id === AGENT_PANEL_ID ? notice : {})} />);
  if (city !== null) {
    const ownSelection = live
      ? {
          selectedId: ownId,
          select: (id: string | null) =>
            selection.select(id === null ? null : city.sceneId(owner, id)),
        }
      : selection;
    render = (id, Overlay, props) => {
      const own = shared(id, props);
      if (own !== undefined) return own;
      if (id === bubblesOverlay.id && live) {
        return <Bubbles {...props} store={store} seedOf={seedOf} unasked={page !== undefined} />;
      }
      if (id === fileScreenOverlay.id) return <CityFileScreen store={city.scene} />;
      if (id !== ACTION_CARD_ID && id !== AGENT_PANEL_ID) return <Overlay {...props} />;
      if (page !== undefined) {
        // Nothing is answered or read here: what is known of the agent, and no more.
        return id === AGENT_PANEL_ID && selection.selectedId !== null && ownId !== null
          ? closable(
              id,
              <page.Panel
                agentId={selection.selectedId}
                ownId={ownId}
                store={city.project(owner)}
              />,
            )
          : null;
      }
      // PresentedAgentPanel hands these on to AgentPanel.
      const forPanel =
        id === AGENT_PANEL_ID
          ? {
              costSource: sole ? undefined : noCost,
              ...(live ? { feedFocus: city.feedFocus(owner) } : {}),
              ...notice,
            }
          : {};
      return closable(
        id,
        <PresentedSidebar
          key={owner}
          store={live ? city.project(owner) : store}
          recordedTarget={recordedTarget}
          liveTarget={city.plain(liveTarget)}
        >
          <Overlay {...props} {...forPanel} selection={ownSelection} />
        </PresentedSidebar>,
      );
    };
  }

  const storage = useMemo(localStorageOrNull, []);
  const covered = size !== "desktop" && (sidebar === ACTION_CARD_ID || sidebar === AGENT_PANEL_ID);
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
              <Covered.Provider value={covered}>
                <OverlayHost
                  registry={registry}
                  enabled={ENABLED}
                  sidebar={sidebar}
                  sidebarFirst={sidebar === SETTINGS_OVERLAY_ID}
                  mode={mode}
                  surface={surface}
                  selectors={selectors}
                  selection={selection}
                  anchors={worldAnchors}
                  runIntent={noIntent}
                  storage={storage}
                  render={render}
                />
              </Covered.Provider>
            </ListSource.Provider>
          </PresentedSidebar>
          {sidebar === SETTINGS_OVERLAY_ID ? null : <SettingsToggle />}
          {/* Said here, once; the open panel shows the same words to the eye. */}
          <p role="status" className={styles.notified}>
            {closed ? REQUEST_CLOSED : null}
          </p>
          <Shortcuts
            {...words}
            selectedId={selection.selectedId}
            mode={mode}
            waiting={waiting}
            openLive={openLive}
            stayLive={history.stayLive}
            // A recording's IDs are its project's own, which another project may repeat.
            shown={shown}
            current={(agentId) => (live ? city?.ref(agentId)?.projectId : projectId)}
          />
        </SettingsOpenContext.Provider>
      </DrawerHost.Provider>
      <p className={styles.badge}>
        {page !== undefined
          ? page.name
          : connection === "stale"
            ? "Taskville · stale"
            : paired
              ? "Taskville · paired"
              : "Taskville"}
      </p>
    </div>
  );
}
