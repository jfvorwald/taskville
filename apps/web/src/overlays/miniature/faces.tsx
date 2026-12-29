import { type CSSProperties, memo, type RefCallback, useSyncExternalStore } from "react";
import { projectColor } from "../../city/agents/identity.ts";
import { breakNote } from "../../city/agents/label.ts";
import { projectTint } from "../project-picker/registry.ts";
import { getSettingsStore } from "../settings/store.ts";
import type { Rect } from "./layout.ts";
import styles from "./miniature.module.css";
import type { Card } from "./model.ts";

// M11.18: what is drawn of the cards. The city moves them on every step of a walk, so each is built
// again only when what it says or where it is has changed.

/** How much of the suit's hue a mark and a line keep: the most that reads 3 to 1 everywhere. */
export const MARK_SHARE = 0.75;

/** The card's project colour: a tint that reads as text, and the suit's own for mark and line. */
export const tinted = ({ projectId }: Card): CSSProperties =>
  projectId === undefined
    ? {}
    : ({
        "--tv-project": projectTint(projectId),
        "--tv-project-mark": `color-mix(in srgb, ${projectColor(projectId)} ${MARK_SHARE * 100}%, var(--tv-text))`,
      } as CSSProperties);

/** What the card says is happening, or is asked. */
export function Sentence({ card }: { card: Card }) {
  return (
    <span className={styles.action}>
      {card.need !== undefined && <span className={styles.unseen}>{card.need} · </span>}
      {card.action}
    </span>
  );
}

/** Read from right to left, by its first letter, as `dir="auto"` has it. */
const LEFTWARD =
  /^[^\p{L}]*[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}]/u;

/**
 * A name in parts, so that a long one gives way in turn (`.card .name`). What tells it apart is its
 * sign, or else its last word, and goes last. Of a path that is the parent: a folder comes with one
 * only where somebody else has the same folder. The parts stand from left to right, so what is read
 * the other way stays whole, and is cut on the side where its less telling end is.
 */
function Name({ name, sign }: { name: string; sign: string | undefined }) {
  const whole = LEFTWARD.test(name);
  const last =
    sign === undefined ? Math.max(name.lastIndexOf(" "), 0) : name.length - sign.length - 1;
  const cut = whole ? 0 : last;
  const leftward = whole || LEFTWARD.test(name.slice(cut));
  const slash = sign === undefined ? -1 : name.indexOf("/", cut);
  const end = slash === -1 || leftward ? name.length : slash + 1;
  const cutRight = leftward && (whole || slash === -1);
  return (
    <>
      {cut > 0 && <span data-start="">{name.slice(0, cut)}</span>}
      <span data-sign={cutRight ? "cut-right" : ""}>
        <span dir="auto">{name.slice(cut, end)}</span>
      </span>
      {end < name.length && <span data-rest="">{name.slice(end)}</span>}
    </>
  );
}

/** From here on a name may be longer than the room its row can always give. */
const LONG_NAME = 12;

export interface CardFaceProps {
  readonly card: Card;
  /** Where it goes; absent for one with no place, which stays drawn and hidden to be measured. */
  readonly left: number | undefined;
  readonly top: number | undefined;
  readonly lit: boolean;
  readonly breakTime: boolean;
  /** How long a request has waited. */
  readonly age: string | undefined;
  readonly watch: RefCallback<HTMLElement>;
  readonly onPick: (card: Card) => void;
  readonly onPoint: (key: string | null) => void;
}

export const CardFace = memo(function CardFace(props: CardFaceProps) {
  const { card, left, top, lit, breakTime, age, watch, onPick, onPoint } = props;
  const { request } = card;
  const settings = getSettingsStore();
  const { singleKeys } = useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot,
  );
  const key = singleKeys && request !== undefined && request.number <= 9 ? request.number : null;
  const long = card.sign !== undefined || card.name.length > LONG_NAME ? "" : undefined;
  const note = breakTime ? breakNote(card.action, card.onBreak) : null;
  return (
    <button
      type="button"
      ref={watch}
      className={request === undefined ? styles.card : `${styles.card} ${styles.need}`}
      style={{
        ...tinted(card),
        transform: left === undefined ? undefined : `translate(${left}px, ${top}px)`,
        visibility: left === undefined ? "hidden" : "visible",
      }}
      data-card={card.key}
      data-testid="agent-label"
      data-agent-id={card.agentId}
      data-project={card.projectId}
      data-state={card.state}
      data-urgent={card.urgent ? "true" : undefined}
      data-request={request?.id}
      data-refs={request?.refs}
      aria-keyshortcuts={key === null ? undefined : String(key)}
      data-lit={lit ? "true" : undefined}
      data-long={long}
      onClick={() => onPick(card)}
      onPointerEnter={() => onPoint(card.key)}
      onPointerLeave={() => onPoint(null)}
      onFocus={() => onPoint(card.key)}
      onBlur={() => onPoint(null)}
    >
      <span className={styles.who}>
        {request === undefined ? (
          <span className={styles.mark} aria-hidden="true" />
        ) : (
          <span className={styles.number}>{request.number}</span>
        )}
        <bdi className={styles.name} data-long={long}>
          <Name name={card.name} sign={card.sign} />
        </bdi>
        {card.time !== undefined && <span className={styles.time}>{card.time}</span>}
        {card.mark !== undefined && <span className={styles.time}>{card.mark}</span>}
        <span className={styles.where}>
          {card.project !== undefined && <bdi className={styles.project}>{card.project}</bdi>}
          {age !== undefined && <span className={styles.age}>{age}</span>}
        </span>
      </span>
      <Sentence card={card} />
      {request?.offer !== undefined && <span className={styles.offer}>{request.offer}</span>}
      {card.second.map((text) => (
        <span key={text} className={styles.detail}>
          {text}
        </span>
      ))}
      {card.stopped !== undefined && (
        <span className={styles.detail} data-testid="agent-label-stopped">
          {card.stopped}
        </span>
      )}
      {note !== null && (
        <span className={styles.detail} data-testid="agent-label-on-break">
          {note}
        </span>
      )}
      {card.onTheWay && <span className={styles.detail}>on the way</span>}
      {card.rig !== undefined && (
        <span className={styles.detail} data-rig="">
          <bdi>{card.rig}</bdi>
        </span>
      )}
    </button>
  );
});

export interface CardLineProps {
  readonly card: Card;
  readonly lit: boolean;
}

/** One card's line. Where it runs is written by the frame (`writeLines`), not rendered. */
export const CardLine = memo(function CardLine({ card, lit }: CardLineProps) {
  return (
    <g
      className={card.request === undefined ? styles.line : styles.needLine}
      style={tinted(card)}
      data-lit={lit ? "true" : undefined}
      data-testid="miniature-line"
      data-for={card.agentId}
      data-line={card.key}
    >
      <line className={styles.casing} />
      <line className={styles.stroke} />
      <circle r="2.5" />
    </g>
  );
});

/** What a line passes under. */
export const Cuts = memo(function Cuts({ id, under }: { id: string; under: readonly Rect[] }) {
  return (
    <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
      <rect width="100%" height="100%" fill="white" />
      {under.map((r) => (
        <rect
          key={`${r.left} ${r.top} ${r.right}`}
          data-testid="miniature-cut"
          x={r.left}
          y={r.top}
          width={r.right - r.left}
          height={r.bottom - r.top}
          fill="black"
        />
      ))}
    </mask>
  );
});
