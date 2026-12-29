// The one file each system starts the kept publisher from (M12.10): a systemd user unit, a launchd
// agent, a task of the Windows scheduler. Pure text, so that it can be shown whole before anything
// is written. It holds paths and fixed words only: no key, no address, no environment.

/** What no format takes safely, or would show as something else than it is. */
const UNWRITABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\u{FFFD}]/u;
/** systemd does not start a program whose own path holds one of these, and reads `$` as it is. */
const NOT_A_PROGRAM = /["'\\*?[$]/;
/** The Windows scheduler puts values in for these, and no Windows path holds a quote. */
const WINDOWS_CHANGES = /%|\$\(|"/;

export interface KeptPaths {
  node: string;
  script: string;
  home: string;
}

/** Why these paths cannot be written for this system, or undefined. */
export function pathProblem(platform: string, paths: KeptPaths): string | undefined {
  const named = [
    ["Node", paths.node],
    ["Taskville", paths.script],
    ["the home", paths.home],
  ] as const;
  for (const [what, path] of named) {
    const bad =
      UNWRITABLE.test(path) ||
      (platform === "win32" && WINDOWS_CHANGES.test(path)) ||
      (platform === "linux" && what === "Node" && NOT_A_PROGRAM.test(path));
    if (bad) {
      return `The path of ${what}, ${JSON.stringify(path)}, holds a character that cannot be written safely into the system's file, so sharing cannot be kept. Move it, or use \`watch on\` without --keep.`;
    }
  }
  return undefined;
}

/** A word of `ExecStart`: quoted, so only C escapes, `%` specifiers and `$` variables are left. */
const unitWord = (word: string, at: number): string => {
  const text = word.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%");
  // Variables are put into the arguments only, never into the program's own path.
  return `"${at === 0 ? text : text.replaceAll("$", () => "$$")}"`;
};

export const unitText = (words: string[]): string =>
  `# Written by \`taskville watch on --keep\`. \`taskville watch off\` removes it.
[Unit]
Description=Taskville watch-only sharing

[Service]
ExecStart=${words.map(unitWord).join(" ")}
Restart=no

[Install]
WantedBy=default.target
`;

const xml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export const plistText = (label: string, words: string[]): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by taskville watch on --keep. taskville watch off removes it. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${words.map((word) => `    <string>${xml(word)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
`;

/** As `CommandLineToArgvW` reads it back. No path holds a quote here (`pathProblem`). */
const windowsWord = (word: string): string => `"${word.replace(/\\+$/, "$&$&")}"`;

/** The arguments of the task's one action, as the scheduler keeps them. */
export const windowsArguments = (words: string[]): string => words.map(windowsWord).join(" ");

export const taskText = (words: string[], user: string): string => {
  const [program = "", ...rest] = words;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Taskville watch-only sharing. taskville watch off removes it.</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${xml(user)}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xml(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(program)}</Command>
      <Arguments>${xml(windowsArguments(rest))}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
};

/** A word of a command as it can be pasted into a POSIX shell. */
export const shellWord = (word: string): string =>
  /^[A-Za-z0-9@%+=:,./_-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
