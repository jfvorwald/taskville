// Gives a plain Node the `process.parentPort` that Electron gives a utility process, with its
// messages from the process that spawned it over Node's own channel. For tests alone.
import { EventEmitter } from "node:events";

const port = new EventEmitter();
process.on("message", (data) => port.emit("message", { data }));
// A channel that is listened to would keep a stopped engine alive.
process.channel?.unref();
Object.assign(process, { parentPort: port });
