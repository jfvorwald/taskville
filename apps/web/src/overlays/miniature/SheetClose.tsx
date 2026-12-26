import { useEffect } from "react";
import { shouldClearOnEscape } from "../../city/interaction/escape.ts";
import { InteractiveRegion } from "../host/InteractiveRegion.tsx";
import styles from "./miniature.module.css";

/**
 * M11.18: under the desktop size, and where there is no city, a sheet is closed by its own control
 * and by Escape; the city's own Escape is on a canvas that may not be there. What stands over the
 * sheet takes the key first and marks it handled.
 */
export function SheetClose({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!shouldClearOnEscape(event)) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <InteractiveRegion className={styles.close}>
      <button type="button" aria-label="Close" onClick={onClose}>
        ×
      </button>
    </InteractiveRegion>
  );
}
