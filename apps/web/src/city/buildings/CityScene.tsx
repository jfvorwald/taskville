import { useThree } from "@react-three/fiber";
import { useLayoutEffect } from "react";
import { NoToneMapping } from "three";
import { CITY_LAYOUT, type CityLayout } from "../layout/index.ts";
import { Backdrop } from "./Backdrop.tsx";
import { BreakProps } from "./BreakProps.tsx";
import { Buildings } from "./Buildings.tsx";
import { CityCamera } from "./CityCamera.tsx";
import { Ground } from "./Ground.tsx";
import { GroundLight } from "./GroundLight.tsx";
import { Halos } from "./Halos.tsx";
import { useCityMaterials } from "./materials.ts";
import { PlaceSigns } from "./PlaceSigns.tsx";
import { type CityPalette, DEFAULT_CITY_PALETTE } from "./palette.ts";
import { Scenery } from "./Scenery.tsx";

/**
 * The static city: camera, light, ground, streets, plaza, buildings and scenery, drawn from the
 * layout data. Agents (M3.05) mount beside it. Lights and sky come from `DayNightLighting` (M3.12).
 */
export function CityScene({
  layout = CITY_LAYOUT,
  palette = DEFAULT_CITY_PALETTE,
}: {
  layout?: CityLayout;
  palette?: CityPalette;
}) {
  const materials = useCityMaterials(palette);
  // The palettes are the colors on screen. A film curve over them dulls every one, the lit
  // windows most of all. Set on the renderer here, so that whatever mounts the city draws it so.
  const gl = useThree((state) => state.gl);
  useLayoutEffect(() => {
    const previous = gl.toneMapping;
    gl.toneMapping = NoToneMapping;
    return () => {
      gl.toneMapping = previous;
    };
  }, [gl]);
  return (
    <>
      {/* Beside the city group, not in it: the camera moves, and drei adds a group of its own. */}
      <CityCamera layout={layout} />
      <PlaceSigns layout={layout} />
      <group name="city" matrixAutoUpdate={false}>
        <Ground layout={layout} materials={materials} />
        <GroundLight layout={layout} materials={materials} />
        <Buildings layout={layout} materials={materials} />
        <Scenery layout={layout} materials={materials} />
        <BreakProps layout={layout} materials={materials} />
        <Halos layout={layout} materials={materials} />
        <Backdrop layout={layout} palette={palette} />
      </group>
    </>
  );
}
