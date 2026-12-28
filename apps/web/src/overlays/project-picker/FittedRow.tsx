import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { InteractiveRegion } from "../host/InteractiveRegion.tsx";

const followWindow = (changed: () => void) => {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
};

type FittedRowProps = Omit<ComponentProps<typeof InteractiveRegion>, "children"> & {
  /** How many items there may be at most. */
  readonly most: number;
  /** The last step down, where the row holds only what it cannot do without. */
  readonly least: number;
  /** Changes with whatever stands in the row or beside it: then it is measured from `most` again. */
  readonly watch: string;
  readonly children: (room: number) => ReactNode;
};

/**
 * A row that holds as many items as there is room for: before it is painted, one fewer for as long
 * as it is wider than the place it has (M11.43). Names, counts, words and window are all of many
 * widths, so no number of items is right for a window.
 */
export function FittedRow({ most, least, watch, children, ...rest }: FittedRowProps) {
  const row = useRef<HTMLDivElement>(null);
  // The type grows with both sides of the window.
  const size = useSyncExternalStore(
    followWindow,
    () => `${window.innerWidth} x ${window.innerHeight}`,
  );
  // Another theme's font, History taking another width, a sentence that grows as time passes: then
  // what stands beside the row, or the room it keeps free, has another size.
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const box = row.current;
    const observer = new ResizeObserver(() => setTurn((last) => last + 1));
    for (const other of box?.parentElement?.children ?? []) {
      if (other === box) continue;
      // And what it holds: it may be a wrapper that has no box of its own.
      for (const part of [other, ...other.children]) observer.observe(part, { box: "border-box" });
    }
    return () => observer.disconnect();
  }, []);
  const state = `${turn} ${size} ${most} ${watch}`;
  const [fit, setFit] = useState({ state, room: most });
  const room = fit.state === state ? fit.room : most;
  useLayoutEffect(() => {
    const box = row.current;
    if (box && room > least && box.scrollWidth > box.clientWidth + 1)
      setFit({ state, room: room - 1 });
  });
  return (
    // What is drawn only while it has the focus is gone once it leaves.
    <InteractiveRegion {...rest} ref={row} onBlur={() => setTurn((last) => last + 1)}>
      {children(room)}
    </InteractiveRegion>
  );
}
