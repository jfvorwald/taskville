export interface Chosen {
  origin: string;
  /** From the engine's record: whether it reads the p key. */
  keyListener?: boolean | undefined;
}

export interface Probes {
  /** The engine recorded in the Taskville home, if it lives: `taskville start`'s own check. */
  recorded(): Promise<Chosen | undefined>;
  /** The origin of the last link that was given to the app. */
  remembered: string | undefined;
  /** Where an engine started from this home would listen. */
  fallback: string;
  answers(origin: string): Promise<boolean>;
}

/**
 * Show a running engine the app knows (`recorded`: from the home's record), ask for the link of
 * one it does not, or start one.
 */
export type Choice =
  | ({ kind: "show"; recorded: boolean } & Chosen)
  | { kind: "ask" }
  | { kind: "start" };

/**
 * Which engine. Only the home's record and a link the person gave vouch for an address: whatever
 * merely answers on the port is not loaded until its link is given.
 */
export async function chooseEngine(probes: Probes): Promise<Choice> {
  const recorded = await probes.recorded();
  if (recorded !== undefined) return { kind: "show", recorded: true, ...recorded };
  if (probes.remembered !== undefined && (await probes.answers(probes.remembered))) {
    return { kind: "show", recorded: false, origin: probes.remembered };
  }
  return { kind: (await probes.answers(probes.fallback)) ? "ask" : "start" };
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
