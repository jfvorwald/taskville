// The whole stage: a real engine fed with the fixture, the real relay, the recorder, the real
// `taskville watch on --yes` and, where asked, the two simulated rigs and a viewer.

import { join } from "node:path";
import type { MomentName } from "../../../../fixtures/moments/index.ts";
import { CLI, type Engine, engineEnv, fakeOs, startEngine } from "./engine.ts";
import { HERE, type Proc, runProc, Stack, startProc, throwaway, until } from "./proc.ts";
import { type Recorder, recorder } from "./recorder.ts";
import { type Relay, type Signer, signer, startRelay, viewer } from "./relay.ts";
import { exampleState, simulatedRig } from "./rigs.ts";
import { CHOSEN, type Names, send, spool, world } from "./world.ts";

const broken = join(HERE, "preload", "broken.mjs");

/** The names of the three rigs, given to their keys at the relay. */
export const RIG = "Paper Tern";
export const SIM_A = "Spool Heron";
export const SIM_B = "Copper Snipe";

export interface StageOptions {
  moment?: MomentName;
  /** What the owner chose to call the projects and sessions. */
  names?: Names;
  /**
   * Each session starts at the moment's own time, minutes apart, not all at once: the engine
   * restarts and takes the starts from its spool.
   */
  dated?: boolean;
  /** A changed copy of the publisher and the relay: the control of the searches. */
  broken?: boolean;
  /** The state before the moment's first minute is played before sharing starts. */
  populate?: boolean;
  /** A front: the publisher sends to it in place of the recorder. It is closed with the stage. */
  through?: (
    relay: Relay,
    signing: Signer,
    engine: Engine,
  ) => Promise<{ url: string; close: () => unknown }>;
}

export async function stage(options: StageOptions = {}) {
  const stack = new Stack();
  try {
    return await build(stack, options);
  } catch (error) {
    await stack.close();
    throw error;
  }
}

async function build(stack: Stack, options: StageOptions) {
  const dir = throwaway(stack);
  const engine = await startEngine(stack, dir);
  const names = options.names ?? CHOSEN;
  const show = await world(engine, dir, options.moment ?? "everyday", names);
  const before = show.moment.sources.filter((source) => source.atMs < 0);
  if (options.populate !== false) {
    const starts = (source: (typeof before)[number]) =>
      options.dated === true &&
      (source.kind === "claude-code" || source.kind === "codex") &&
      source.payload.hook_event_name === "SessionStart";
    if (options.dated === true) {
      await engine.stop();
      spool(engine.home, show, before.filter(starts), Date.now());
      await engine.start();
    }
    for (const source of before.filter((one) => !starts(one))) await send(engine, show, source);
  }

  const signing = await signer(dir);
  const relay = await startRelay(stack, dir, signing, { broken: options.broken === true });
  await relay.start();
  const keys = { rig: "", a: "", b: "" };
  keys.rig = await relay.add(RIG);
  keys.a = await relay.add(SIM_A);
  keys.b = await relay.add(SIM_B);
  const record = await recorder(stack, () => relay.port);
  const front = await options.through?.(relay, signing, engine);
  if (front !== undefined) stack.add(() => front.close());
  const target = front?.url ?? record.url;

  const env = engineEnv(dir);
  const watch = (...args: string[]) => [
    "--import",
    fakeOs,
    CLI,
    "watch",
    ...args,
    "--home",
    engine.home,
  ];
  for (const project of show.projects) {
    await runProc(stack, watch("name", "--project", project.id, "--name", project.chosen), { env });
  }
  await runProc(stack, watch("name", "--sessions", "--name", names.session), { env });

  let publisher: Proc | undefined;
  /** Every `watch on` of this stage, for the search of what they printed. */
  const publishers: Proc[] = [];
  const on = async () => {
    const args = watch("on", "--yes", "--relay", target);
    publisher = startProc(stack, options.broken ? ["--import", broken, ...args] : args, {
      env,
      input: `${keys.rig}\n`,
    });
    publishers.push(publisher);
    await publisher.said("Sharing is on since");
    return publisher;
  };

  return {
    /** Aborted when the stage closes. */
    signal: stack.signal,
    stack,
    dir,
    engine,
    show,
    signing,
    relay,
    keys,
    record,
    target,
    watch,
    env,
    on,
    publisher: () => publisher as Proc,
    publishers,
    /** A viewer signed in as the owner. */
    async look(url = relay.url) {
      return viewer(stack, url, { "cf-access-jwt-assertion": await signing.token() });
    },
    /** The two simulated rigs, sending, to the relay or to what stands in front of it. */
    async others(url: () => string = () => relay.url) {
      const a = simulatedRig(stack, url, keys.a, exampleState(SIM_A, names.simulated));
      const b = simulatedRig(stack, url, keys.b, exampleState(SIM_B, "Snipe"));
      await a.start();
      await b.start();
      return { a, b };
    },
    /** Waits until the relay has been sent a state. */
    async sending(record_: Recorder = record): Promise<void> {
      await until("a first state", () => record_.states().length > 0);
    },
    close: () => stack.close(),
  };
}
export type Stage = Awaited<ReturnType<typeof stage>>;
