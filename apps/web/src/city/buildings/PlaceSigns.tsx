import { useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Matrix4, OrthographicCamera, type Vector3 } from "three";
import { worldAnchors } from "../../overlays/host/index.ts";
import { CITY_CAMERA, type CityLayout, fitZoom, type QueueArm } from "../layout/index.ts";
import { agentAnchorId } from "../movement/anchorId.ts";
import { movementLabels } from "../movement/labels.ts";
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

/** Whoever stands at a place of one of these lines, where they are on the ground. */
function standingIn(queue: readonly QueueArm[]): (readonly [x: number, z: number])[] {
  return movementLabels.getSnapshot().flatMap(({ id }) => {
    const head = worldAnchors.getAnchor(agentAnchorId(id));
    if (head === undefined) return [];
    const [x, , z] = head;
    const inLine = queue.some((arm) => {
      const rank = Math.round((x - arm.x) / arm.step);
      return (
        rank >= 0 &&
        Math.abs(z - arm.z) < AT_PLACE &&
        Math.abs(x - arm.x - rank * arm.step) < AT_PLACE
      );
    });
    return inLine ? [[x, z] as const] : [];
  });
}

/** Project the landmark envelopes with the camera already used for the city. */
export function PlaceSigns({ layout }: { layout: CityLayout }) {
  const gl = useThree((state) => state.gl);
  const invalidate = useThree((state) => state.invalidate);
  const elements = useRef<HTMLSpanElement[]>([]);
  const bounds = useRef(new Map<Element, ResizeObserverSize>());
  const projection = useMemo(() => new Matrix4(), []);
  const previous = useRef({ matrix: new Matrix4(), width: 0, height: 0 });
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
    // The people waiting at Security are kept clear of too: place the signs again when the line
    // changes, which no camera move tells.
    const line = places.find(({ area }) => area.id === "security")?.area.queue ?? [];
    let stood = JSON.stringify(standingIn(line));
    // Everyone who moved in one frame has moved by the time the queued look runs.
    let asked = false;
    const compare = () => {
      asked = false;
      const now = JSON.stringify(standingIn(line));
      if (now === stood) return;
      stood = now;
      previous.current.width = 0;
      invalidate();
    };
    const look = () => {
      if (asked) return;
      asked = true;
      queueMicrotask(compare);
    };
    const offAnchors = worldAnchors.subscribe(look);
    const offRows = movementLabels.subscribe(look);
    return () => {
      offAnchors();
      offRows();
      observer.disconnect();
      sizes.clear();
      layer.remove();
      elements.current = [];
    };
  }, [gl, invalidate, places]);

  useFrame(({ camera, size }) => {
    // The scene camera is orthographic. Project each envelope's highest screen point using
    // the signs of the projection row, independent of orbit, zoom and viewport.
    if (!(camera instanceof OrthographicCamera)) return;
    camera.updateMatrixWorld();
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const last = previous.current;
    if (size.width === last.width && size.height === last.height && projection.equals(last.matrix))
      return;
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
    for (const [wx, wz] of standingIn(security?.queue ?? [])) {
      const x = screenX(m[0] * wx + m[8] * wz + m[12]);
      const bottom = screenY(m[1] * wx + m[9] * wz + m[13]);
      occupied.push({ left: x - halfBody, top: bottom - bodyHeight, right: x + halfBody, bottom });
      waitingFeet = Math.max(waitingFeet, bottom);
    }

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
      const box = choices
        .map(({ center, bottom }) => ({
          left: center - halfWidth,
          top: bottom - height,
          right: center + halfWidth,
          bottom,
        }))
        .find(
          (box) =>
            box.left >= 0 &&
            box.right <= size.width &&
            box.top >= 0 &&
            box.bottom <= size.height &&
            !occupied.some((other) => overlaps(box, other)),
        );
      sign.hidden = box === undefined;
      if (box) {
        occupied.push(box);
        sign.style.left = `${box.left + halfWidth}px`;
        sign.style.top = `${box.bottom}px`;
      }
    }
  });
  return null;
}
