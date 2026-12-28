// Loaded before each test file: Ctrl-C on the checks closes what that file had started, which
// Vitest, cancelling its run, would not.

import { closeAll, onStop } from "./proc.ts";

onStop(() => void closeAll());
