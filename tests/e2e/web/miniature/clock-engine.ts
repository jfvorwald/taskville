// Loaded before the engine (node --import), so that it reads the same clock as its page.

import { shiftClock } from "./clock.ts";

shiftClock(Number(process.env.SHIFT_MS));
