// M12.06: for a page served under a content security policy without `unsafe-eval`. Zod asks for
// `Function("")` once, to see whether it may build its own readers, and a browser reports that
// even though the failure is caught. Import this before any module that has a schema.
import { z } from "zod";

z.config({ jitless: true });
