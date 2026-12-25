import { Mesh, type Object3D, Sprite, Vector3 } from "three";
import type { Emote } from "./emote.ts";
import type { PulseState } from "./pulse.ts";
import { emoteMaterial, pulseStep, ringGeometry, ringMaterial } from "./resources.ts";

// What stands beside a robot that wants attention: an amber ring on the ground around someone who
// needs you, and an emote. The raised palm and the trouble outline belong to the robot itself.
// Marks are created the first time they are needed and then only shown, hidden and re-materialed,
// so a frame allocates nothing.

/** World meters above the street: just over the raised plaza, where people stop to ask. */
const RING_LIFT = 0.1;
const worldScale = new Vector3();
export const EMOTE_SIZE = 0.62;
/** Beside the helmet, on the viewer's left whatever way the robot faces: the palm is on the right. */
const EMOTE_ASIDE = 1.25;
export const EMOTE_Y = 3.1;
/** The middle of a small text badge beside a full-size helmet, on the same side, past the vane. */
export const BADGE_ASIDE = 1.8;
/** A badge that can show together with an emote sits below it. */
export const BADGE_BELOW_EMOTE_Y = 2.4;

/** Puts an emote where a robot of `scale` wears them. */
export function placeEmote(sprite: Sprite, scale = 1): void {
  sprite.scale.set(EMOTE_SIZE, EMOTE_SIZE, 1);
  sprite.center.set(0.5 + (EMOTE_ASIDE * scale) / EMOTE_SIZE, 0.5);
  sprite.position.y = EMOTE_Y * scale;
}

export interface AttentionMarks {
  update(pulse: PulseState, emote: Emote | null): void;
  /** Removes the marks from the agent; shared resources stay pooled. */
  dispose(): void;
}

function noRaycast(): void {}

/** Marks `o` as decoration: the hover glow skips it and picking passes through it. */
function decoration<T extends Object3D>(o: T): T {
  o.userData.isHull = true;
  o.raycast = noRaycast;
  return o;
}

export function createAttentionMarks(root: Object3D): AttentionMarks {
  let ring: Mesh | undefined;
  let sprite: Sprite | undefined;
  // What the ring was last given, so a frame with the same look assigns nothing.
  let shownStep = -1;

  return {
    update(pulse, emote) {
      if (pulse.ring) {
        const step = pulseStep(pulse.intensity);
        if (ring === undefined) {
          ring = decoration(new Mesh(ringGeometry(), ringMaterial(step)));
          ring.renderOrder = 5;
          root.add(ring);
        }
        if (step !== shownStep) {
          shownStep = step;
          ring.material = ringMaterial(step);
        }
        // An agent can change size while it asks.
        ring.position.y = RING_LIFT / root.getWorldScale(worldScale).y;
        ring.visible = true;
      } else if (ring !== undefined) ring.visible = false;

      if (emote !== null) {
        if (sprite === undefined) {
          sprite = decoration(new Sprite(emoteMaterial(emote)));
          placeEmote(sprite);
          sprite.renderOrder = 11;
          root.add(sprite);
        }
        sprite.material = emoteMaterial(emote);
        sprite.visible = true;
      } else if (sprite !== undefined) {
        sprite.visible = false;
      }
    },
    dispose() {
      ring?.removeFromParent();
      sprite?.removeFromParent();
      ring = undefined;
      sprite = undefined;
      shownStep = -1;
    },
  };
}
