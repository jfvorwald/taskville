import {
  type ComponentProps,
  type ReactNode,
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
  /** Changes with whatever stands in the row or beside it: then it is measured from `most` again. */
  readonly watch: string;
  /** With no room even for one: what the row cannot do without. */
  readonly children: (room: number) => ReactNode;
};

/**
 * A row that holds as many items as there is room for: before it is painted, one fewer for as long
 * as it is wider than the place it has (M11.43). Names, counts, words and window are all of many
 * widths, so no number of items is right for a window.
 */
export function FittedRow({ most, watch, children, ...rest }: FittedRowProps) {
  const row = useRef<HTMLDivElement>(null);
  // The type grows with both sides of the window.
  const size = useSyncExternalStore(
    followWindow,
    () => `${window.innerWidth} x ${window.innerHeight}`,
  );
  const state = `${size} ${most} ${watch}`;
  const [fit, setFit] = useState({ state, room: most });
  const room = fit.state === state ? fit.room : most;
  useLayoutEffect(() => {
    const box = row.current;
    if (box && room > 0 && box.scrollWidth > box.clientWidth + 1) setFit({ state, room: room - 1 });
  });
  return (
    <InteractiveRegion {...rest} ref={row}>
      {children(room)}
    </InteractiveRegion>
  );
}
