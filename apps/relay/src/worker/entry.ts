// What the release bundles into worker.js: the front, and the Durable Object's class. A Worker's
// module may export nothing else.

import { createFront } from "./front.ts";

export { WatchRelay } from "./object.ts";
export default createFront();
