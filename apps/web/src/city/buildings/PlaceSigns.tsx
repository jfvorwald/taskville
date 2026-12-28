import { useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Matrix4, OrthographicCamera, type Vector3 } from "three";
import { worldAnchors } from "../../overlays/host/index.ts";
import { drawnHelpers, movingSessions, walkingHelpers } from "../crew/subagents/bodies.ts";
import { CITY_CAMERA, type CityLayout, fitZoom, type QueueArm } from "../layout/index.ts";
import { agentAnchorId } from "../movement/anchorId.ts";
import { movementLabels } from "../movement/labels.ts";
import { HAND_UP, HELPER } from "../movement/silhouette.ts";
import { partCorners } from "./Buildings.tsx";
import { hullInView } from "./inView.ts";
import styles from "./PlaceSigns.module.css";
import { buildingParts } from "./parts.ts";

interface ScreenBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function overlaps(a: ScreenBox, b: ScreenBox): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** Whether a drawn part reaches the viewport. Its box can still touch an edge after it has left. */
function inView(corners: readonly Vector3[], m: Matrix4["elements"]): boolean {
  return hullInView(
    corners.map(({ x, y, z }) => [
      m[0] * x + m[4] * y + m[8] * z + m[12],
      m[1] * x + m[5] * y + m[9] * z + m[13],
    ]),
  );
}

const SIGN_GAP = 4;
/** How far a sign moves along its roof before it leaves the place above it. */
const SIGN_NUDGE = 12;
const MIN_SIGN_VIEW = 540;
const COURIER_WIDTH = 36;
const COURIER_HEIGHT = 70;
const PALM_SIZE = 16;
/** How near a place in line, in meters, somebody has to stand to be waiting at it. */
const AT_PLACE = 0.05;
/** How far, in meters, somebody may seem to move from one frame to the next and still stand. */
const STILL = 0.001;
/** A small robot's label point hangs lower than this, a full-size one's higher. */
const SMALL_BELOW = 3.5;

interface Figure {
  x: number;
  z: number;
  small: boolean;
  asking: boolean;
}

/** Everyone the city draws: those who stand, and those not yet seen to. */
interface Crowd {
  readonly stand: Map<string, Figure>;
  /** `seen` once a frame has noted where they are, for the next one to compare. */
  readonly stir: Map<string, Figure & { seen: boolean }>;
}

const stayed = (was: Figure, x: number, z: number) =>
  Math.abs(was.x - x) < STILL && Math.abs(was.z - z) < STILL;

/**
 * Sorts out who has come, gone or moved. `stirred`: somebody is new on the move. `changed`: who
 * is to be kept clear of is not who it was.
 */
function lookAround({ stand, stir }: Crowd): { stirred: boolean; changed: boolean } {
  let stirred = false;
  let changed = false;
  const here = new Set<string>();
  for (const { id, urgent } of movementLabels.getSnapshot()) {
    const head = worldAnchors.getAnchor(agentAnchorId(id));
    // One behind the crew's marker is labelled there and has no body.
    if (head === undefined || drawnHelpers(worldAnchors).get(id) === null) continue;
    here.add(id);
    const [x, y, z] = head;
    const stood = stand.get(id);
    if (stood && stayed(stood, x, z)) {
      changed ||= stood.asking !== urgent;
      stood.asking = urgent;
      continue;
    }
    changed = stand.delete(id) || changed;
    const moving = stir.get(id);
    if (moving) moving.asking = urgent;
    else {
      stir.set(id, { x, z, small: y < SMALL_BELOW, asking: urgent, seen: false });
      stirred = true;
    }
  }
  for (const id of stand.keys()) if (!here.has(id)) changed = stand.delete(id) || changed;
  for (const id of stir.keys()) if (!here.has(id)) stir.delete(id);
  return { stirred, changed };
}

const atPlace = (queue: readonly QueueArm[], { x, z }: Figure) =>
  queue.some((arm) => {
    const rank = Math.round((x - arm.x) / arm.step);
    return (
      rank >= 0 &&
      Math.abs(z - arm.z) < AT_PLACE &&
      Math.abs(x - arm.x - rank * arm.step) < AT_PLACE
    );
  });

/** Project the landmark envelopes with the camera already used for the city. */
export function PlaceSigns({ layout }: { layout: CityLayout }) {
  const gl = useThree((state) => state.gl);
  const invalidate = useThree((state) => state.invalidate);
  const elements = useRef<HTMLSpanElement[]>([]);
  const bounds = useRef(new Map<Element, ResizeObserverSize>());
  const projection = useMemo(() => new Matrix4(), []);
  const previous = useRef({ matrix: new Matrix4(), width: 0, height: 0 });
  const crowd = useRef<Crowd>({ stand: new Map(), stir: new Map() });
  /** Somebody came to rest or left since the names were placed. */
  const stale = useRef(false);
  /** Where each name last stood, while the camera and the sizes stay. */
  const kept = useRef(new Map<string, ScreenBox>());
  const places = useMemo(
    () =>
      layout.areas
        .map((area) => ({
          area,
          movable: area.id === "dispatch" || area.id === "security",
          parts: buildingParts(area).map((part) => ({
            position: part.position,
            size: part.size,
            corners: partCorners(part),
            anchorsSign:
              part.role === "roof" ||
              part.role === "feature" ||
              (area.id === "security" && part.role === "body"),
          })),
        }))
        // Place roof signs first so the two side signs can fall back without displacing them.
        .sort((a, b) => Number(a.movable) - Number(b.movable)),
    [layout],
  );
  const desktopZoom = useMemo(
    () => fitZoom({ width: 1440, height: 900 }, CITY_CAMERA, layout),
    [layout],
  );

  useLayoutEffect(() => {
    const parent = gl.domElement.parentElement;
    if (!parent) return;
    const layer = document.createElement("div");
    layer.className = styles.layer;
    const sizes = bounds.current;
    // Keep layout reads out of the frame loop. Font swaps and responsive type
    // update the observer even when the camera itself hasn't moved.
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const border = entry.borderBoxSize[0];
        if (border) sizes.set(entry.target, border);
      }
      previous.current.width = 0;
      invalidate();
    });
    elements.current = places.map(({ area }) => {
      const element = document.createElement("span");
      element.className = styles.sign;
      element.textContent = area.name;
      element.dataset.placeSign = area.id;
      element.hidden = true;
      layer.append(element);
      observer.observe(element, { box: "border-box" });
      return element;
    });
    parent.append(layer);
    previous.current.width = 0;
    invalidate();
    // Those who stand are kept clear of too: place the names again when one comes to rest or
    // leaves, which no camera move tells.
    const people = crowd.current;
    // Everyone who moved in one frame has moved by the time the queued look runs.
    let asked = false;
    const compare = () => {
      asked = false;
      const { stirred, changed } = lookAround(people);
      if (changed) stale.current = true;
      if (stirred || changed) invalidate();
    };
    const look = () => {
      if (asked) return;
      asked = true;
      queueMicrotask(compare);
    };
    lookAround(people);
    const offAnchors = worldAnchors.subscribe(look);
    const offRows = movementLabels.subscribe(look);
    return () => {
      offAnchors();
      offRows();
      people.stand.clear();
      people.stir.clear();
      observer.disconnect();
      sizes.clear();
      layer.remove();
      elements.current = [];
    };
  }, [gl, invalidate, places]);

  useFrame(({ camera, size }) => {
    // One stands who is where the frame before saw them, on no way anywhere.
    const { stand, stir } = crowd.current;
    for (const [id, figure] of stir) {
      const head = worldAnchors.getAnchor(agentAnchorId(id));
      if (head === undefined) continue;
      const [wx, , wz] = head;
      // Whoever draws the body says whether it is on a way: what the city said of a helper
      // before the crew layer took it over is still there.
      const onWay = drawnHelpers(worldAnchors).has(id) ? walkingHelpers : movingSessions;
      if (figure.seen && stayed(figure, wx, wz) && !onWay(worldAnchors).has(id)) {
        stir.delete(id);
        stand.set(id, figure);
        stale.current = true;
        continue;
      }
      // A canvas that draws only on demand still needs the frame that compares.
      if (!figure.seen) invalidate();
      figure.x = wx;
      figure.z = wz;
      figure.seen = true;
    }

    // The scene camera is orthographic. Project each envelope's highest screen point using
    // the signs of the projection row, independent of orbit, zoom and viewport.
    if (!(camera instanceof OrthographicCamera)) return;
    camera.updateMatrixWorld();
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const last = previous.current;
    const same =
      size.width === last.width && size.height === last.height && projection.equals(last.matrix);
    if (same && !stale.current) return;
    stale.current = false;
    // A new view or size places every name afresh.
    if (!same) kept.current.clear();
    last.matrix.copy(projection);
    last.width = size.width;
    last.height = size.height;
    if (size.width < MIN_SIGN_VIEW || size.height < MIN_SIGN_VIEW) {
      // Study A leaves place names off the miniature in the smallest layouts.
      for (const sign of elements.current) sign.hidden = true;
      return;
    }
    const m = projection.elements;
    const screenX = (x: number) => ((1 + x) * size.width) / 2;
    const screenY = (y: number) => ((1 - y) * size.height) / 2;
    const scale = camera.zoom / desktopZoom;
    const halfBody = (COURIER_WIDTH * scale) / 2;
    const bodyHeight = COURIER_HEIGHT * scale;
    const palm = PALM_SIZE * scale;
    const occupied: ScreenBox[] = [];
    let securityFeet = 0;
    for (const slot of layout.slots) {
      const x = screenX(m[0] * slot.x + m[8] * slot.z + m[12]);
      const bottom = screenY(m[1] * slot.x + m[9] * slot.z + m[13]);
      const top = bottom - bodyHeight;
      const right = x + halfBody;
      occupied.push(
        { left: x - halfBody, top, right, bottom },
        { left: right, top: top - palm / 2, right: right + palm, bottom: top + palm / 2 },
      );
      if (slot.areaId === "security") securityFeet = Math.max(securityFeet, bottom);
    }

    let waitingFeet = 0;
    const security = places.find(({ area }) => area.id === "security")?.area;
    for (const figure of stand.values()) {
      const x = screenX(m[0] * figure.x + m[8] * figure.z + m[12]);
      const bottom = screenY(m[1] * figure.x + m[9] * figure.z + m[13]);
      // A measured outline around these feet, at this zoom.
      const drawn = ([l, t, r, b]: (typeof HELPER)[number]): ScreenBox => ({
        left: x + l * scale,
        top: bottom + t * scale,
        right: x + r * scale,
        bottom: bottom + b * scale,
      });
      if (figure.small) occupied.push(...HELPER.map(drawn));
      else {
        occupied.push({
          left: x - halfBody,
          top: bottom - bodyHeight,
          right: x + halfBody,
          bottom,
        });
        if (figure.asking) occupied.push(drawn(HAND_UP));
      }
      if (security && atPlace(security.queue, figure)) waitingFeet = Math.max(waitingFeet, bottom);
    }

    const free = (box: ScreenBox) => !occupied.some((other) => overlaps(box, other));
    const stands = (sign: HTMLSpanElement, id: string, box: ScreenBox) => {
      sign.hidden = false;
      occupied.push(box);
      kept.current.set(id, box);
      sign.style.left = `${(box.left + box.right) / 2}px`;
      sign.style.top = `${box.bottom}px`;
    };
    const wanting: { sign: HTMLSpanElement; id: string; boxes: ScreenBox[] }[] = [];
    for (const [index, { area, parts }] of places.entries()) {
      const sign = elements.current[index];
      const border = sign && bounds.current.get(sign);
      if (!sign || !border) continue;
      const { cx, cz } = area.footprint;
      const x = m[0] * cx + m[8] * cz + m[12];
      let top = -Infinity;
      let low = Infinity;
      let right = -Infinity;
      let left = Infinity;
      let visible = false;
      for (const { position, size, corners, anchorsSign } of parts) {
        const centerX = m[0] * position.x + m[4] * position.y + m[8] * position.z + m[12];
        const centerY = m[1] * position.x + m[5] * position.y + m[9] * position.z + m[13];
        const reachX =
          (Math.abs(m[0]) * size.x + Math.abs(m[4]) * size.y + Math.abs(m[8]) * size.z) / 2;
        const reachY =
          (Math.abs(m[1]) * size.x + Math.abs(m[5]) * size.y + Math.abs(m[9]) * size.z) / 2;
        const partLeft = centerX - reachX;
        const partRight = centerX + reachX;
        const partLow = centerY - reachY;
        const partTop = centerY + reachY;
        // A wall or trim can still be in view after the roof passes the viewport edge.
        visible ||=
          partLeft < 1 && partRight > -1 && partLow < 1 && partTop > -1 && inView(corners, m);
        if (anchorsSign) {
          top = Math.max(top, partTop);
          low = Math.min(low, partLow);
          right = Math.max(right, partRight);
          left = Math.min(left, partLeft);
        }
      }
      if (!visible) {
        sign.hidden = true;
        continue;
      }
      const center = screenX(x);
      const above = screenY(top) - SIGN_GAP;
      const halfWidth = border.inlineSize / 2;
      const height = border.blockSize;
      const leftSide = screenX(left) - halfWidth - SIGN_GAP;
      const rightSide = screenX(right) + halfWidth + SIGN_GAP;
      const front = screenY(low);
      const choices = [
        { center, bottom: above },
        { center: center - SIGN_NUDGE, bottom: above },
        { center: center + SIGN_NUDGE, bottom: above },
        { center: leftSide, bottom: screenY(top) + height },
        { center: rightSide, bottom: screenY(top) + height },
        { center: leftSide, bottom: above },
        { center: rightSide, bottom: above },
        { center: leftSide, bottom: front },
        { center: rightSide, bottom: front },
      ];
      if (area.id === "dispatch") {
        const shoulder = m[1] * cx + m[5] * (area.height - 0.58) + m[9] * cz + m[13];
        choices.unshift({
          center: rightSide,
          bottom: screenY(shoulder) + height / 2,
        });
      } else if (area.id === "security") {
        choices.unshift(
          { center, bottom: front + height + SIGN_GAP },
          { center, bottom: securityFeet + height + SIGN_GAP },
          { center, bottom: Math.max(securityFeet, waitingFeet) + height + SIGN_GAP },
        );
      }
      const boxes = choices
        .map(({ center, bottom }) => ({
          left: center - halfWidth,
          top: bottom - height,
          right: center + halfWidth,
          bottom,
        }))
        .filter(
          (box) =>
            box.left >= 0 && box.right <= size.width && box.top >= 0 && box.bottom <= size.height,
        );
      wanting.push({ sign, id: area.id, boxes });
    }

    // A name whose place is still one of its choices, and free, keeps it, before any other
    // looks for one: so that none is pushed off a place it stands well in.
    const moving = wanting.filter(({ sign, id, boxes }) => {
      const was = kept.current.get(id);
      const box =
        was &&
        boxes.find(
          (box) => Math.abs(box.left - was.left) < 0.5 && Math.abs(box.bottom - was.bottom) < 0.5,
        );
      if (!box || !free(box)) return true;
      stands(sign, id, box);
      return false;
    });
    for (const { sign, id, boxes } of moving) {
      const box = boxes.find(free);
      if (box) stands(sign, id, box);
      else {
        sign.hidden = true;
        kept.current.delete(id);
      }
    }
  });
  return null;
}
