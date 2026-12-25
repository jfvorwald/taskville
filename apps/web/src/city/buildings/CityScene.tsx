import { CITY_LAYOUT, type CityLayout } from "../layout/index.ts";
import { BreakProps } from "./BreakProps.tsx";
import { Buildings } from "./Buildings.tsx";
import { CityCamera } from "./CityCamera.tsx";
import { Ground } from "./Ground.tsx";
import { GroundLight } from "./GroundLight.tsx";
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
      </group>
    </>
  );
}
