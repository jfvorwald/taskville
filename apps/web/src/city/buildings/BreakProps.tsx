import { useMemo } from "react";
import { BoxGeometry, type BufferGeometry, CylinderGeometry } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { BreakProp, CityLayout } from "../layout/index.ts";
import { Instances, type InstanceTransform } from "./Instances.tsx";
import type { CityMaterials } from "./materials.ts";

const COUNTER_HEIGHT = 1.0;
const STOOL_HEIGHT = 0.65;
const BENCH_HEIGHT = 0.5;
const BENCH_BACK = 0.95;
export const LAMP_POLE_HEIGHT = 2.0;
const LAMP_HEAD_SIZE = 0.3;

type Kind = BreakProp["kind"];

/** A box of this size with its middle at `x`, `y`, `z`. */
function slab(w: number, h: number, d: number, x: number, y: number, z: number): BufferGeometry {
  return new BoxGeometry(w, h, d).translate(x, y, z);
}

/** An upright round piece with its middle `y` above the ground. */
function disc(radius: number, h: number, y: number): BufferGeometry {
  return new CylinderGeometry(radius, radius, h, 14).translate(0, y, 0);
}

/** One geometry of the parts, which it takes and disposes. It stands on the ground at y 0. */
function joined(parts: BufferGeometry[]): BufferGeometry {
  const whole = mergeGeometries(parts, false) as BufferGeometry;
  for (const part of parts) part.dispose();
  return whole;
}

/** A top that overhangs a narrower front. */
function counter(x: number, z: number): BufferGeometry {
  const top = 0.12;
  return joined([
    slab(x * 1.3, COUNTER_HEIGHT - top, z * 1.92, 0, (COUNTER_HEIGHT - top) / 2, 0),
    slab(x * 2, top, z * 2, 0, COUNTER_HEIGHT - top / 2, 0),
  ]);
}

/** A round seat on one leg. */
function stool(radius: number): BufferGeometry {
  const seat = 0.14;
  return joined([
    disc(radius * 1.15, seat, STOOL_HEIGHT - seat / 2),
    disc(radius * 0.3, STOOL_HEIGHT - seat, (STOOL_HEIGHT - seat) / 2),
    disc(radius * 0.8, 0.06, 0.03),
  ]);
}

/** A seat on two ends, with a back on the side away from the default view. */
function bench(x: number, z: number): BufferGeometry {
  const seat = 0.12;
  const end = (side: number) =>
    slab(0.14, BENCH_HEIGHT - seat, z * 1.5, side * (x - 0.22), (BENCH_HEIGHT - seat) / 2, 0);
  const post = (side: number) =>
    slab(
      0.1,
      BENCH_BACK - BENCH_HEIGHT,
      0.1,
      side * (x - 0.22),
      (BENCH_BACK + BENCH_HEIGHT) / 2,
      -z,
    );
  return joined([
    slab(x * 2, seat, z * 1.8, 0, BENCH_HEIGHT - seat / 2, 0),
    end(-1),
    end(1),
    post(-1),
    post(1),
    slab(x * 2, 0.24, 0.12, 0, BENCH_BACK - 0.12, -z),
  ]);
}

/** The bar counter and stools, the smoke corner bench and lamp, one instanced mesh per shape. */
export function BreakProps({
  layout,
  materials,
}: {
  layout: CityLayout;
  materials: CityMaterials;
}) {
  const { geometry, items } = useMemo(() => {
    const props = layout.breakSites.flatMap((s) => s.props);
    const ofKind = (kind: Kind) => props.filter((p) => p.kind === kind);
    const half = (kind: Kind) => {
      const first = ofKind(kind)[0];
      return { x: first?.halfX ?? 0, z: first?.halfZ ?? 0 };
    };
    const place = (kind: Kind, y = 0): InstanceTransform[] =>
      ofKind(kind).map((p) => ({ x: p.x, y, z: p.z }));
    return {
      geometry: {
        counter: counter(half("counter").x, half("counter").z),
        stool: stool(half("stool").x),
        bench: bench(half("bench").x, half("bench").z),
        pole: new BoxGeometry(half("lamp").x * 2, LAMP_POLE_HEIGHT, half("lamp").z * 2),
        head: new BoxGeometry(LAMP_HEAD_SIZE, LAMP_HEAD_SIZE, LAMP_HEAD_SIZE),
      },
      items: {
        counters: place("counter"),
        stools: place("stool"),
        benches: place("bench"),
        poles: place("lamp", LAMP_POLE_HEIGHT / 2),
        heads: place("lamp", LAMP_POLE_HEIGHT + LAMP_HEAD_SIZE / 2),
      },
    };
  }, [layout]);
  return (
    <group name="break-props" matrixAutoUpdate={false}>
      <Instances
        geometry={geometry.counter}
        material={materials.lambert.barCounter}
        items={items.counters}
      />
      <Instances
        geometry={geometry.stool}
        material={materials.lambert.barStool}
        items={items.stools}
      />
      <Instances
        geometry={geometry.bench}
        material={materials.lambert.smokeBench}
        items={items.benches}
      />
      <Instances
        geometry={geometry.pole}
        material={materials.lambert.lampPole}
        items={items.poles}
      />
      <Instances geometry={geometry.head} material={materials.lampGlow} items={items.heads} />
    </group>
  );
}
