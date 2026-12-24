import { useEffect, useMemo } from "react";
import { AdditiveBlending, CanvasTexture, MeshBasicMaterial, PlaneGeometry } from "three";
import type { CityLayout } from "../layout/index.ts";
import { Instances } from "./Instances.tsx";
import type { CityMaterials } from "./materials.ts";
import { doorThreshold } from "./parts.ts";

/** One reusable radial texture on the ground for contact shadows and gentle local light. */
export function GroundLight({
  layout,
  materials,
}: {
  layout: CityLayout;
  materials: CityMaterials;
}) {
  const resources = useMemo(() => {
    const canvas = document.createElement("canvas");
    const size = 64;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const c = size / 2;
      const gradient = ctx.createRadialGradient(c, c, 0, c, c, c);
      gradient.addColorStop(0, "rgba(255,255,255,0.94)");
      gradient.addColorStop(0.55, "rgba(255,255,255,0.42)");
      gradient.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, size, size);
    }
    const map = new CanvasTexture(canvas);
    const plane = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const contact = new MeshBasicMaterial({
      map,
      color: "#06101d",
      transparent: true,
      opacity: 0.63,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const spill = new MeshBasicMaterial({
      map,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    return { map, plane, contact, spill };
  }, []);
  useEffect(
    () => () => {
      resources.map.dispose();
      resources.plane.dispose();
      resources.contact.dispose();
      resources.spill.dispose();
    },
    [resources],
  );

  const items = useMemo(() => {
    const contacts = layout.areas.map(({ footprint }) => ({
      x: footprint.cx + 0.62,
      y: 0.055,
      z: footprint.cz - 0.22,
      scale: { x: footprint.halfX * 3.4, y: 1, z: footprint.halfZ * 3.35 },
    }));
    const spills = layout.areas.map((area) => {
      const door = doorThreshold(area);
      return { x: door.x, y: 0.065, z: door.z + 0.5, scale: { x: 2.3, y: 1, z: 2.25 } };
    });
    for (const lamp of layout.props.lamps) {
      spills.push({ x: lamp.x, y: 0.065, z: lamp.z, scale: { x: 1.65, y: 1, z: 1.65 } });
    }
    spills.push({
      x: layout.plaza.cx,
      y: 0.095,
      z: layout.plaza.cz,
      scale: { x: 4.8, y: 1, z: 4.8 },
    });
    return { contacts, spills };
  }, [layout]);

  // Share the lamp material's live color so the spill follows the same clock and palette.
  resources.spill.color = materials.lampGlow.color;
  return (
    <group name="ground-light" matrixAutoUpdate={false}>
      <Instances geometry={resources.plane} material={resources.contact} items={items.contacts} />
      <Instances geometry={resources.plane} material={resources.spill} items={items.spills} />
    </group>
  );
}
