import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useReducer,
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
 * Says whether the row has to be measured again, because anything in the place it stands in was
 * written, or it or an element in it came to another size. Measuring forces style and layout, so it
 * is not done for a render that changed nothing (M11.49).
 */
function useStale(row: RefObject<HTMLDivElement | null>) {
  const stale = useRef(true);
  const watching = useRef<{
    written: MutationObserver;
    sizes: ResizeObserver;
    observed: WeakSet<Element>;
  } | null>(null);
  /** A size that changed with no render of its own asks for one. */
  const [, look] = useReducer((n: number) => n + 1, 0);
  useEffect(
    () => () => {
      watching.current?.written.disconnect();
      watching.current?.sizes.disconnect();
      watching.current = null;
    },
    [],
  );
  return () => {
    const box = row.current;
    if (box === null) return false;
    if (watching.current === null) {
      const written = new MutationObserver(() => {
        stale.current = true;
      });
      written.observe(box.parentElement ?? box, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      const sizes = new ResizeObserver(() => {
        stale.current = true;
        look();
      });
      watching.current = { written, sizes, observed: new WeakSet() };
      stale.current = true;
    }
    const { written, sizes, observed } = watching.current;
    // Once each: an element observed again is reported again, and the row would be drawn for that.
    for (const element of [box, ...box.children]) {
      if (observed.has(element)) continue;
      observed.add(element);
      sizes.observe(element, { box: "border-box" });
    }
    const due = written.takeRecords().length > 0 || stale.current;
    stale.current = false;
    return due;
  };
}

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
  // Another theme's font, or History taking another width: then what stands beside the row, or the
  // room it keeps free, has another size.
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const box = row.current;
    const observer = new ResizeObserver(() => setTurn((last) => last + 1));
    for (const other of box?.parentElement?.children ?? []) {
      if (other !== box) observer.observe(other, { box: "border-box" });
    }
    return () => observer.disconnect();
  }, []);
  const state = `${turn} ${size} ${most} ${watch}`;
  const [fit, setFit] = useState({ state, room: most });
  const room = fit.state === state ? fit.room : most;
  const stale = useStale(row);
  /** What the row was last measured as. */
  const measured = useRef("");
  useLayoutEffect(() => {
    const of = `${room} ${state}`;
    const due = stale() || measured.current !== of;
    const box = row.current;
    if (!due || box === null) return;
    measured.current = of;
    if (room > least && box.scrollWidth > box.clientWidth + 1) setFit({ state, room: room - 1 });
  });
  return (
    // What is drawn only while it has the focus is gone once it leaves.
    <InteractiveRegion {...rest} ref={row} onBlur={() => setTurn((last) => last + 1)}>
      {children(room)}
    </InteractiveRegion>
  );
}
