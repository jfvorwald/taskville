import { expect, vi } from "vitest";
import { userEvent } from "vitest/browser";

/**
 * A real click on a row that says how long its agent has worked. `userEvent.click` looks the
 * element up again by its accessible name, and that name changes with every minute: a click that
 * is slow enough for a minute to pass waits for a name that is gone. So each try finds the row
 * anew and looks for it only briefly. A try that runs out has pressed nothing.
 */
export const clickRow = (row: () => HTMLElement | null | undefined) =>
  vi.waitFor(
    async () => {
      const found = row();
      expect(found ?? null).not.toBeNull();
      await userEvent.click(found as HTMLElement, { timeout: 10_000 });
    },
    { timeout: 60_000 },
  );
