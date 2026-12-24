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
  const projection = useMemo(() => new Matrix4(), []);
  const previous = useRef({ matrix: new Matrix4(), width: 0, height: 0 });
  const places = useMemo(
    () =>
      layout.areas.map((area) => ({
        area,
        roof: buildingParts(area).filter(({ role }) => role === "roof" || role === "feature"),
      })),
    [layout],
  );

  useLayoutEffect(() => {
    const parent = gl.domElement.parentElement;
    if (!parent) return;
    const layer = document.createElement("div");
    layer.className = styles.layer;
    elements.current = places.map(({ area }) => {
      const element = document.createElement("span");
      element.className = styles.sign;
      element.textContent = area.name;
      element.hidden = true;
      layer.append(element);
      return element;
    });
    parent.append(layer);
    previous.current.width = 0;
    invalidate();
    return () => {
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
    for (const [index, { area, roof }] of places.entries()) {
      const sign = elements.current[index];
      if (!sign) continue;
      const { cx, cz } = area.footprint;
      const x = m[0] * cx + m[8] * cz + m[12];
      let top = -Infinity;
      for (const { position, size } of roof) {
        const y = m[1] * position.x + m[5] * position.y + m[9] * position.z + m[13];
        const reach =
          (Math.abs(m[1]) * size.x + Math.abs(m[5]) * size.y + Math.abs(m[9]) * size.z) / 2;
        top = Math.max(top, y + reach);
      }
      const left = ((1 + x) * size.width) / 2;
      const bottom = ((1 - top) * size.height) / 2 - 4;
      sign.hidden = left < 0 || left > size.width || bottom < 0 || bottom > size.height;
      sign.style.left = `${left}px`;
      sign.style.top = `${bottom}px`;
    }
  });
  return null;
}
