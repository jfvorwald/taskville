import { OrthographicCamera } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import type { OrthographicCamera as OrthographicCameraImpl } from "three";
import { drawer } from "../../overlays/agent-list/drawer.ts";
import { useDesktop } from "../../overlays/header/desktop.ts";
import {
  CITY_CAMERA,
  CITY_LAYOUT,
  type CityLayout,
  cameraPosition,
  fitZoom,
} from "../layout/index.ts";

/** Half the list drawer's width: how far the city moves right while it is open. */
const ASIDE = 160;

/**
 * Under the desktop size the camera buttons stand over the city's two empty corners and the
 * words are under it, so little is left empty around the city (M11.30).
 */
const CLOSE: typeof CITY_CAMERA = { ...CITY_CAMERA, margin: 0.04 };

const fittedZooms = new WeakMap<OrthographicCameraImpl, number>();

/** The current fit calculated by CityCamera for this camera's viewport and layout. */
export function cityCameraFit(camera: OrthographicCameraImpl): number | undefined {
  return fittedZooms.get(camera);
}

/**
 * The fixed isometric camera: orthographic, looking at the city center from the south-east,
 * zoomed to fit the whole ground slab in the canvas. It becomes the scene's default camera.
 */
export function CityCamera({ layout = CITY_LAYOUT }: { layout?: CityLayout }) {
  const size = useThree((s) => s.size);
  const ref = useRef<OrthographicCameraImpl>(null);
  const position = cameraPosition(CITY_CAMERA);
  const invalidate = useThree((s) => s.invalidate);
  const open = useSyncExternalStore(drawer.subscribe, drawer.getSnapshot);
  const desktop = useDesktop();
  const framing = desktop ? CITY_CAMERA : CLOSE;
  const zoom = fitZoom({ width: size.width, height: size.height }, framing, layout);
  const aside = open && desktop ? ASIDE : 0;
  // A view offset moves what is drawn without changing its scale or how the city is looked at,
  // and everything that projects through the camera follows.
  useLayoutEffect(() => {
    const cam = ref.current;
    if (!cam) return;
    const { width, height } = size;
    if (aside === 0) cam.clearViewOffset();
    else cam.setViewOffset(width, height, -aside, 0, width, height);
    cam.updateProjectionMatrix();
    invalidate();
  }, [aside, size, invalidate]);
  useLayoutEffect(() => {
    if (ref.current) fittedZooms.set(ref.current, zoom);
  }, [zoom]);
  useLayoutEffect(() => {
    const cam = ref.current;
    if (!cam) return;
    // Orientation is fixed; drei refreshes the projection when the zoom or canvas size changes.
    cam.lookAt(CITY_CAMERA.target.x, CITY_CAMERA.target.y, CITY_CAMERA.target.z);
  }, []);
  return (
    <OrthographicCamera
      ref={ref}
      makeDefault
      position={[position.x, position.y, position.z]}
      zoom={zoom}
      near={CITY_CAMERA.near}
      far={CITY_CAMERA.far}
    />
  );
}
