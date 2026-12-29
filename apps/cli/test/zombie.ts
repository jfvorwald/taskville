// A process that has ended and that its parent never reaps, as a killed engine under a parent
// that does not wait (Linux).
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";

const parents: ChildProcess[] = [];

export function reapAll(): void {
  for (const parent of parents.splice(0)) parent.kill("SIGKILL");
}

export async function unreaped(): Promise<number> {
  // The shell becomes a `sleep`, which waits for nobody. Its child is ended only after that: a
  // shell still running would reap it.
  const parent = spawn("sh", ["-c", "sleep 30 & echo $!; exec sleep 30"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  parents.push(parent);
  const pid = await new Promise<number>((done) => {
    parent.stdout?.once("data", (line) => done(Number(String(line).trim())));
  });
  const until = async (file: string, says: string) => {
    while (!readFileSync(file, "utf8").includes(says)) {
      await new Promise((done) => setTimeout(done, 20));
    }
  };
  await until(`/proc/${parent.pid}/comm`, "sleep");
  process.kill(pid, "SIGKILL");
  await until(`/proc/${pid}/stat`, ") Z ");
  return pid;
}
