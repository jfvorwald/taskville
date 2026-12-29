// A process that has ended and that its parent never reaps, as a killed engine under a parent
// that does not wait (Linux).
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";

const parents: ChildProcess[] = [];

export function reapAll(): void {
  for (const parent of parents.splice(0)) parent.kill("SIGKILL");
}

export async function unreaped(): Promise<number> {
  // The shell's child ends at once; the shell has become a `sleep`, which waits for nobody.
  const parent = spawn("sh", ["-c", "true & echo $!; exec sleep 30"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  parents.push(parent);
  const pid = await new Promise<number>((done) => {
    parent.stdout?.once("data", (line) => done(Number(String(line).trim())));
  });
  while (!readFileSync(`/proc/${pid}/stat`, "utf8").includes(") Z ")) {
    await new Promise((done) => setTimeout(done, 20));
  }
  return pid;
}
