import assert from "node:assert/strict";
import { test } from "node:test";
import { Robot, footPath } from "./model.js";
const project = { mark: "kite", color: "#c3b4ff" };
test("the walk plants feet and holds an open hand clear of the face while waiting", () => {
  for (const name of ["courier", "pip"]) {
    const body = new Robot(name, project);
    for (let i = 0; i <= 100; i++) {
      const f = i / 100;
      const { y, z } = footPath(f);
      assert.ok(y >= 0 && Number.isFinite(z));
      if (f <= 0.5) {
        assert.equal(y, 0);
        assert.ok(Math.abs(z - (0.15 - 0.6 * f)) < 1e-6);
      }
      body.pose("walk", f);
      body.root.updateMatrixWorld();
      assert.ok(body.root.getObjectByName("helmet").matrixWorld.elements.every(Number.isFinite));
    }
    body.pose("ask", 0);
    body.root.updateMatrixWorld();
    const p = body.root.getObjectByName("palm-light");
    const face = body.root.getObjectByName("helmet");
    assert.ok(p.visible && p.matrixWorld.elements[12] > 0.32);
    assert.ok(p.matrixWorld.elements[13] > face.matrixWorld.elements[13]);
    body.pose("stand", 0);
    assert.equal(p.visible, false);
  }
});

test("a stride uses rigid arm segments, opposite arm swing and a planted sole", () => {
  for (const name of ["courier", "pip"]) {
    const body = new Robot(name, project);
    const lengths = body.arms.map((a) => [a.upper.scale.y, a.lower.scale.y]);
    for (let i = 0; i <= 100; i++) {
      const phase = i / 100;
      body.pose("walk", phase);
      let planted = false;
      for (const [j, a] of body.arms.entries()) {
        const l = body.legs[j];
        if (l.foot.position.y === 0) planted = true;
        const error = Math.max(
          Math.abs(a.upper.scale.y - lengths[j][0]),
          Math.abs(a.lower.scale.y - lengths[j][1]),
        );
        assert.ok(error < 1e-6, "arm stretched");
        if (i === 0 || i === 50) assert.ok(l.foot.position.z * (a.hand.position.z - 0.04) < 0);
      }
      assert.ok(planted);
    }
  }
});

test("the raised glove has air between it and the helmet at both default angles", () => {
  for (const name of ["courier", "pip"]) {
    const body = new Robot(name, project);
    body.pose("ask", 0);
    for (const yaw of [(-24 * Math.PI) / 180, -0.18, -0.13]) {
      body.root.rotation.y = yaw;
      body.root.updateMatrixWorld();
      // Project x for every visible vertex. Both cameras are orthographic.
      function extent(node, combine, initial) {
        let out = initial;
        node.traverseVisible((m) => {
          if (!m.geometry) return;
          const v = m.geometry.attributes.position,
            e = m.matrixWorld.elements;
          for (let i = 0; i < v.count; i++)
            out = combine(out, e[0] * v.getX(i) + e[4] * v.getY(i) + e[8] * v.getZ(i) + e[12]);
        });
        return out;
      }
      const left = extent(body.arms[1].hand, Math.min, Infinity);
      const right = extent(body.head, Math.max, -Infinity);
      assert.ok(left - right > 0.024, name + " gap in street pixels " + (left - right) * 77);
    }
  }
});
