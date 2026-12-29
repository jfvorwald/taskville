export interface Chosen {
  origin: string;
  /** From the engine's record: whether it reads the p key. */
  keyListener?: boolean | undefined;
}

/** What the home's record leads to: its live engine, or why the home is not read. */
export type Recorded = (Chosen & { proven: boolean }) | { refused: string } | undefined;

export interface Probes {
  /** The engine recorded in the Taskville home, if it lives: `taskville start`'s own check. */
  recorded(): Promise<Recorded>;
  /** The origin of the last link that was given to the app: a look at the home can take it away. */
  remembered(): string | undefined;
  /** Where an engine started from this home would listen, if that can be known. */
  fallback: string | undefined;
  answers(origin: string): Promise<boolean>;
}

/**
 * Show a running engine the app knows (`recorded`: from the home's record), ask for the link of
 * one it does not, or start one. Or do nothing: a home that is refused, or whose engine is from
 * before keys and cannot prove it is the one, is no reason to look elsewhere.
 */
export type Choice =
  | ({ kind: "show"; recorded: boolean } & Chosen)
  | { kind: "ask" }
  | { kind: "start" }
  | { kind: "refused"; why: string }
  | { kind: "old" };

/**
 * Which engine. Only the home's record and a link the person gave vouch for an address: whatever
 * merely answers on the port is not loaded until its link is given.
 */
export async function chooseEngine(probes: Probes): Promise<Choice> {
  const found = await probes.recorded();
  if (found !== undefined) {
    if ("refused" in found) return { kind: "refused", why: found.refused };
    const { proven, ...engine } = found;
    return proven ? { kind: "show", recorded: true, ...engine } : { kind: "old" };
  }
  const remembered = probes.remembered();
  if (remembered !== undefined && (await probes.answers(remembered))) {
    return { kind: "show", recorded: false, origin: remembered };
  }
  // Not known: a start fails on what is wrong with the port or the configuration, and says so.
  const other = probes.fallback !== undefined && (await probes.answers(probes.fallback));
  return { kind: other ? "ask" : "start" };
}

/**
 * A look at the home's engine, after which every address the home named has lost its saved link,
 * also one whose record went while its engine was asked: `live` reads the record as `names` does,
 * at once, before it asks anybody.
 */
export async function lookAtHome<Found>(home: {
  names(): string | undefined;
  live(): Promise<Found>;
  drop(at: string | undefined): Promise<void>;
}): Promise<Found> {
  const before = home.names();
  const found = await home.live();
  const after = home.names();
  await home.drop(before);
  if (after !== before) await home.drop(after);
  return found;
}

export { answersAsTaskville } from "@taskville/cli/src/runtime-info.ts";

/** One sentence on why an engine the app started gave no link. */
export function failureSentence(output: string, exitCode: number): string {
  const said = output
    .split("\n")
    .find((line) => line.startsWith("taskville: "))
    ?.slice("taskville: ".length);
  if (said === undefined) {
    return `The engine stopped before it gave a link (exit code ${exitCode}). Run pnpm taskville start in a terminal to see why.`;
  }
  return said.replace(/#pair=\S+/g, "#pair=...");
}

/**
 * Whether the engine has said it will do no more: it failed, it stopped, or another one was there
 * first. Electron's utility process stays alive after its script, so its end has to be read.
 */
export function engineOver(stdout: string, stderr: string): boolean {
  const lines = (output: string) => output.split("\n").slice(0, -1);
  return (
    lines(stderr).some((line) => line.startsWith("taskville: ")) ||
    lines(stdout).some(
      (line) =>
        line === "Taskville engine stopped" || line.startsWith("Taskville is already running at "),
    )
  );
}

/**
 * Whether to say now that `dead`, an engine of the app's own, stopped: it is still the app's engine,
 * and its city is in front. `city` is the address of the city in front, if a city is.
 */
export const saysStopped = <Engine extends { link: { origin: string } | undefined }>(
  dead: Engine,
  own: Engine | undefined,
  city: string | undefined,
): boolean => own === dead && city !== undefined && city === dead.link?.origin;
