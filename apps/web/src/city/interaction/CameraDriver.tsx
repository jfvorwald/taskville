import { useFrame } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import type { OrthographicCamera } from "three";
import { cityCameraFit } from "../buildings/CityCamera.tsx";
import { createCameraPose } from "./cameraPose.ts";
import { type CameraRig, cameraRig } from "./cameraRig.ts";

const EPSILON = 1e-6;
const externalFits = new WeakMap<OrthographicCamera, number>();

/**
 * Applies the user's camera adjustment (`cameraRig`) on top of M3.04's `CityCamera`: a turn about
 * the vertical axis through the city center, and a zoom factor. The default pose is whatever the
 * camera has when the turn is zero (it is read, not recomputed), so Reset restores exactly what
 * was on screen before. With the default view it writes nothing; otherwise it compares before
 * writing, so a still camera costs a few number comparisons per frame and no allocation.
 * Renders nothing.
 */
export function CameraDriver({ rig = cameraRig }: { rig?: CameraRig }) {
  const view = useRef(rig.getSnapshot());
  const pose = useRef(createCameraPose());
  useEffect(() => {
    view.current = rig.getSnapshot();
    return rig.subscribe(() => {
      view.current = rig.getSnapshot();
    });
  }, [rig]);

  // Update before the sign layer and other screen projections, even when mounted after them.
  useFrame(({ camera }) => {
    if ((camera as OrthographicCamera).isOrthographicCamera !== true) return;
    const cam = camera as OrthographicCamera;
    let fit = cityCameraFit(cam) ?? externalFits.get(cam);
    if (fit === undefined) {
      fit = cam.zoom;
      externalFits.set(cam, fit);
    }
    const v = view.current;

    const zoom = fit * v.zoom;
    if (Math.abs(cam.zoom - zoom) > EPSILON) {
      cam.zoom = zoom;
      cam.updateProjectionMatrix();
    }

    pose.current.apply(cam, v.azimuthOffset, v.panX, v.panZ);
  }, -1);
  return null;
}
