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

/** The running engine to show, or undefined when the app has to start one. */
export async function chooseEngine(probes: Probes): Promise<Chosen | undefined> {
  const recorded = await probes.recorded();
  if (recorded !== undefined) return recorded;
  for (const origin of [probes.remembered, probes.fallback]) {
    if (origin !== undefined && (await probes.answers(origin))) return { origin };
  }
  return undefined;
}

/** An engine refuses `/health` to a caller with no credential, in a shape of its own. */
export async function answersAsTaskville(origin: string): Promise<boolean> {
  try {
    const response = await fetch(`${origin}/health`, {
      redirect: "manual",
      signal: AbortSignal.timeout(2000),
    });
    const body = (await response.json()) as { error?: { code?: unknown } } | null;
    return response.status === 401 && body?.error?.code === "unauthorized";
  } catch {
    return false;
  }
}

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
