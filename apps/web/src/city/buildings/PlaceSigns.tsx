import { useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Matrix4 } from "three";
import type { CityLayout } from "../layout/index.ts";
import styles from "./PlaceSigns.module.css";
import { buildingParts } from "./parts.ts";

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
      layout.areas.map((area) => {
        const parts = buildingParts(area);
        return {
          area,
          silhouette: parts.filter(
            ({ role }) =>
              role === "roof" || role === "feature" || (area.id === "security" && role === "body"),
          ),
        };
      }),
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
      element.hidden = true;
      layer.append(element);
      observer.observe(element, { box: "border-box" });
      return element;
    });
    parent.append(layer);
    previous.current.width = 0;
    invalidate();
    return () => {
      observer.disconnect();
      sizes.clear();
      layer.remove();
      elements.current = [];
    };
  }, [gl, invalidate, places]);

  useFrame(({ camera, size }) => {
    // The scene camera is orthographic. Project each envelope's highest screen point using
    // the signs of the projection row, independent of orbit, zoom and viewport.
    if (!("isOrthographicCamera" in camera)) return;
    camera.updateMatrixWorld();
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const last = previous.current;
    if (size.width === last.width && size.height === last.height && projection.equals(last.matrix))
      return;
    last.matrix.copy(projection);
    last.width = size.width;
    last.height = size.height;
    const m = projection.elements;
    for (const [index, { area, silhouette }] of places.entries()) {
      const sign = elements.current[index];
      const border = sign && bounds.current.get(sign);
      if (!sign || !border) continue;
      const { cx, cz } = area.footprint;
      const x = m[0] * cx + m[8] * cz + m[12];
      let top = -Infinity;
      let low = Infinity;
      let right = -Infinity;
      for (const { position, size } of silhouette) {
        const y = m[1] * position.x + m[5] * position.y + m[9] * position.z + m[13];
        const reachY =
          (Math.abs(m[1]) * size.x + Math.abs(m[5]) * size.y + Math.abs(m[9]) * size.z) / 2;
        top = Math.max(top, y + reachY);
        low = Math.min(low, y - reachY);
        const centerX = m[0] * position.x + m[4] * position.y + m[8] * position.z + m[12];
        const reachX =
          (Math.abs(m[0]) * size.x + Math.abs(m[4]) * size.y + Math.abs(m[8]) * size.z) / 2;
        right = Math.max(right, centerX + reachX);
      }
      let left = ((1 + x) * size.width) / 2;
      let bottom = ((1 - top) * size.height) / 2 - 4;
      if (area.id === "dispatch") {
        // Keep the tall tower's name just beside its upper wall.
        const shoulder = m[1] * cx + m[5] * (area.height - 0.58) + m[9] * cz + m[13];
        left = ((1 + right) * size.width) / 2 + border.inlineSize / 2 + 5;
        bottom = ((1 - shoulder) * size.height) / 2 + border.blockSize / 2;
      } else if (area.id === "security") {
        // The front gate leaves clear paving below its foundation.
        bottom = ((1 - low) * size.height) / 2 + border.blockSize + 5;
      }
      // The compact miniature leaves landmark names off the canvas, as in Study A.
      sign.hidden =
        size.width < 540 ||
        left - border.inlineSize / 2 < 0 ||
        left + border.inlineSize / 2 > size.width ||
        bottom - border.blockSize < 0 ||
        bottom > size.height;
      sign.style.left = `${left}px`;
      sign.style.top = `${bottom}px`;
    }
  });
  return null;
}
