import { type Object3D, Sprite } from "three";
import type { Emote } from "./emote.ts";
import { emoteMaterial } from "./resources.ts";

// The emote that stands beside a robot's head. The raised palm and the trouble outline belong to
// the robot itself, and the rings on the ground are in `rings.ts`. The emote is created the first
// time it is needed and then only shown, hidden and re-materialed, so a frame allocates nothing.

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
  update(emote: Emote | null): void;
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
  let sprite: Sprite | undefined;

  return {
    update(emote) {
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
      sprite?.removeFromParent();
      sprite = undefined;
    },
  };
}
