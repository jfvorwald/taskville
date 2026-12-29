// Runs a `taskville` command and hands over what it came to, step by step. Its output is read here
// and nowhere else. It runs under this computer's Node, as from a terminal: `install` writes the
// path of the Node that runs it into the hooks, and the app's own would start the app where a hook
// wants its program. `--piped` gives its text and its question as lines of JSON.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { searchPathOnly } from "@taskville/engine/src/config/programs.ts";
import { RUN_LIMIT_MS, searchedEnv } from "../rules/connect.ts";

const CLI = fileURLToPath(new URL("../../../cli/src/main.ts", import.meta.url));
const NO_NODE =
  "taskville: Node was not found on this computer. Start the app with pnpm desktop, or run taskville init in the folder in a terminal.\n";

const NO_PATH =
  "taskville: Nothing was run: this app's PATH names no folder by its full path outside the chosen one, so fix PATH and start the app again.\n";

/** What it printed up to its question or its end. Neither `ask` nor `code`: it took too long. */
export interface Step {
  text: string;
  stderr: string;
  ask?: string;
  code?: number;
}

export interface Run {
  /** Up to its question or its end. */
  first: Promise<Step>;
  /** Answers its question with a yes, and goes on to its end. */
  yes(): Promise<Step>;
  /** Whether it has its yes: what it then writes is not cut off. */
  readonly answered: boolean;
  /** Ends it. One that waits at its question has written nothing of what it asked about. */
  end(): void;
}

export function runTaskville(cwd: string, args: string[]): Run {
  // Programs are started by name in a folder somebody picked, which may hold files of those names:
  // only whole paths of `PATH` outside it are searched, and on Windows not the folder itself.
  searchPathOnly();
  const env = searchedEnv(process.env, cwd);
  if (env === undefined) {
    const none = Promise.resolve({ text: "", stderr: NO_PATH, code: 1 });
    return { first: none, yes: () => none, answered: false, end: () => {} };
  }
  // pnpm's own note of the folder it was run from: the command takes it for its own in a checkout.
  delete env.INIT_CWD;
  const child = spawn(env.TASKVILLE_NODE ?? "node", [CLI, "--piped", ...args], {
    cwd,
    env,
    windowsHide: true,
  });
  let text = "";
  let stderr = "";
  let line = "";
  let answered = false;
  let code: number | undefined;
  let take: ((step: Step) => void) | undefined;
  let limit: NodeJS.Timeout | undefined;
  const end = () => void child.kill("SIGKILL");
  const give = (more: Pick<Step, "ask" | "code">) => {
    clearTimeout(limit);
    take?.({ text, stderr, ...more });
    take = undefined;
    text = "";
    stderr = "";
  };
  const step = () =>
    new Promise<Step>((done) => {
      take = done;
      if (code !== undefined) return give({ code });
      // A run that has its yes is writing: the app never cuts it off.
      if (answered) return;
      limit = setTimeout(() => {
        give({});
        end();
      }, RUN_LIMIT_MS);
    });
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (line + chunk).split("\n");
    line = lines.pop() as string;
    for (const one of lines) {
      const said = JSON.parse(one) as { text?: string; ask?: string };
      text += said.text ?? "";
      if (said.ask !== undefined) give({ ask: said.ask });
    }
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  // The input of a command that has ended takes nothing.
  child.stdin.on("error", () => {});
  child.on("error", () => {
    stderr = NO_NODE;
  });
  child.on("close", (status) => {
    code = status ?? 1;
    give({ code });
  });
  return {
    first: step(),
    yes() {
      answered = true;
      const next = step();
      child.stdin.end("yes\n");
      return next;
    },
    get answered() {
      return answered;
    },
    end,
  };
}
