import { it } from "vitest";
import {
  answering, cleanUp, cli, filesHolding, folder, freePort, processList, record, startApp,
} from "./harness.ts";
import { afterAll } from "vitest";

afterAll(cleanUp);
const t0 = Date.now();
const log = (...a: unknown[]) => process.stdout.write(`DIAG ${((Date.now() - t0) / 1000).toFixed(1)}s ${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`);
const step = async <T>(what: string, run: () => T | Promise<T>): Promise<T | undefined> => {
  log("->", what);
  try {
    const r = await Promise.race([
      Promise.resolve().then(run),
      new Promise<never>((_d, no) => setTimeout(() => no(new Error("stuck 40s")), 40_000)),
    ]);
    log("<-", what);
    return r;
  } catch (error) {
    log("!!", what, String(error).slice(0, 3000));
    return undefined;
  }
};

it("diag", async () => {
  const home = folder("home");
  const profile = folder("profile");
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const app = await step("startApp", () => startApp({ home, port, profile }));
  if (app === undefined) return;
  await step("city", () => app.city(origin));
  log("record", record(home) ?? "none");
  log("output", app.output().slice(-3000));
  await step("storeOf", async () => log(await app.storeOf()));
  await step("seen", async () => log((await app.seen()).urls.map((u) => u.replace(/pair=.*/, "pair=X"))));
  await step("processList", () => log(processList().length));
  await step("filesHolding", () => log(filesHolding("zzzz-nothing", home, profile)));
  await step("unpair", () => cli(["unpair", "--home", home]));
  await step("city again", async () => { await new Promise((d) => setTimeout(d, 8000)); await app.city(origin); });
  await step("close", () => app.close());
  log("record after close", record(home) ?? "none");
  log("answering", await answering(origin));
  log("output", app.output().slice(-3000));
}, 400_000);
