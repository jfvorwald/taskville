import { describe, expect, it } from "vitest";
import { mapCoreHook } from "../src/claude-code/index.ts";
import { localLine } from "../src/redact/context.ts";
import { maskMarker, redactText } from "../src/redact/index.ts";

// M7.12 (#222 gaps G-1 to G-4, #215 F5). Fake secrets are assembled at runtime so no
// token-shaped literal sits in the source. None is real.

function chars(n: number, alphabet: string, seed: number): string {
  let s = seed >>> 0;
  let out = "";
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out += alphabet[(s >>> 8) % alphabet.length];
  }
  return out;
}

const B62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const pw = ["s3", "cr3t", "pa", "ss"].join("");

function expectMasked(input: string, secret: string) {
  const result = redactText(input);
  expect(result.text).not.toContain(secret);
  expect(result.spans.length).toBeGreaterThan(0);
}

describe("M7.12 G-1: quoted docker/podman subcommand", () => {
  it.each([
    ["docker double-quoted login", `docker "login" -p ${pw} reg`],
    ["docker single-quoted login", `docker 'login' -p ${pw} reg`],
    ["podman double-quoted login", `podman "login" -p ${pw} reg`],
    ["docker partly quoted login", `docker lo"gin" -p ${pw} reg`],
    ["docker escaped login", `docker log\\in -p ${pw} reg`],
    ["docker quoted login, --password", `docker "login" --password ${pw} reg`],
    ["docker quoted login, attached -p", `docker "login" -p${pw} reg`],
  ])("masks %s", (_name, input) => {
    expectMasked(input, pw);
  });
});

describe("M7.12 G-2: docker login inside a quoted word", () => {
  it.each([
    ["sh -c single quoted", `docker exec runner sh -c 'docker login -p ${pw} reg'`],
    ["sh -c double quoted", `docker exec runner sh -c "docker login -p ${pw} reg"`],
    ["bash -lc nested podman", `ssh host bash -lc 'podman login --password ${pw} reg'`],
    ["quoted after another docker", `docker ps; docker exec r sh -c 'docker login -p ${pw} reg'`],
    ["inner docker after an outer login", `docker login reg && sh -c 'docker login -p ${pw} reg'`],
  ])("masks %s", (_name, input) => {
    expectMasked(input, pw);
  });
});

describe("M7.12 G-3: no word cap before -p<password>", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`).join(" ");
  it.each([
    ["mysqldump", (n: number) => `mysqldump -u root ${many(n)} -p${pw}`],
    ["mysql", (n: number) => `mysql ${many(n)} -p${pw}`],
  ])("masks the password of %s after many words", (_name, make) => {
    for (const n of [300, 5000]) expectMasked(make(n), pw);
  });

  // sshpass options end at its first non-option word (the command), so a long run of words
  // before -p is not an sshpass password; the uncapped walk is covered by this long command tail.
  it("keeps a port readable in a long sshpass command", () => {
    const input = `sshpass -p ${pw} ssh ${"h ".repeat(400)}-p 2222 host`;
    const result = redactText(input);
    expect(result.text).not.toContain(pw);
    expect(result.text).toContain("-p 2222 host");
  });
});

describe("chained password commands", () => {
  const second = "hunter42";
  const third = "third789";
  const mask = maskMarker("sensitive-value");

  it.each([
    ["mysql", `sshpass -p ${pw} mysql -p${second}`, `sshpass -p ${mask} mysql -p${mask}`],
    [
      "mysql separated by a tab",
      `sshpass -p ${pw}\tmysql -p${second}`,
      `sshpass -p ${mask}\tmysql -p${mask}`,
    ],
    [
      "mysqldump",
      `sshpass -p ${pw} mysqldump -p${second} app`,
      `sshpass -p ${mask} mysqldump -p${mask} app`,
    ],
    [
      "another sshpass with an SSH port",
      `sshpass -p ${pw} sshpass -p${second} ssh -p 2222 host`,
      `sshpass -p ${mask} sshpass -p${mask} ssh -p 2222 host`,
    ],
    [
      "multiple levels inside a shell wrapper",
      `sh -c 'sshpass -p ${pw} sshpass -p ${second} mysql -p${third} app'`,
      `sh -c 'sshpass -p ${mask} sshpass -p ${mask} mysql -p${mask} app'`,
    ],
    [
      "an env wrapper between commands",
      `sshpass -p ${pw} env mysql -p${second}`,
      `sshpass -p ${mask} env mysql -p${mask}`,
    ],
    ["double-quoted mysql", `sshpass -e "mysql" -p${second}`, `sshpass -e "mysql" -p${mask}`],
    [
      "single-quoted mysqldump path",
      `sshpass -p ${pw} '/opt/bin/mysqldump' -p${second}`,
      `sshpass -p ${mask} '/opt/bin/mysqldump' -p${mask}`,
    ],
    [
      "double-quoted sshpass followed by an SSH port",
      `sshpass -p ${pw} "sshpass" -p ${second} ssh -p 2222 host`,
      `sshpass -p ${mask} "sshpass" -p ${mask} ssh -p 2222 host`,
    ],
    [
      "quoted mysql inside a shell wrapper",
      `sh -c 'sshpass -e "mysql" -p${second} app'`,
      `sh -c 'sshpass -e "mysql" -p${mask} app'`,
    ],
  ])("masks passwords in %s", (_name, input, expected) => {
    expect(redactText(input).text).toBe(expected);
  });

  it.each([
    ["relative path with spaces before its first slash", 'sshpass -e "My Tools/bin/mysql" -p', ""],
    ["relative directory ending in a space", 'sshpass -e "My Tools /bin/mysql" -p', ""],
    [
      "relative directory ending in a space inside a shell wrapper",
      `sh -c 'sshpass -e "My Tools /bin/mysql" -p`,
      " app'",
    ],
    ["mysql directory before mysql", "sshpass -e '/opt/mysql/bin/mysql' -p", " app"],
    [
      "mysql client directory before mysqldump",
      'sshpass -e "/opt/mysql client/bin/mysqldump" -p',
      " app",
    ],
    ["bracketed directory before mysql", "sshpass -e '/opt/[mysql client]/bin/mysql' -p", " app"],
    [
      "relative path to nested sshpass",
      'sshpass -e "My Tools/bin/sshpass" -p ',
      " ssh -p 2222 host",
    ],
    [
      "mysql path inside a shell wrapper",
      `sh -c 'sshpass -e "/opt/mysql client/bin/mysql" -p`,
      " app'",
    ],
    ["ordinary absolute path", 'sshpass -e "/opt/bin/mysql" -p', " app"],
  ])("masks quoted executable paths for %s", (_name, before, after) => {
    const input = `${before}${pw}${after}`;
    const masked = `${before}${mask}${after}`;
    expect.soft(redactText(input).text).toBe(masked);
    expect(localLine(`${input}\nprivate synthetic tail`)).toBe(masked);
  });

  it("masks quoted executable paths with a flag-like directory name before the password", () => {
    const input = `sshpass -e "/opt/mysql -p2222/bin/mysql" -p${pw}`;
    expect.soft(redactText(input).text).not.toContain(pw);
    expect(localLine(input) ?? "").not.toContain(pw);
  });

  it.each([
    ["double-quoted MySQL flag and value", `sshpass -e "mysql" "-p${pw}"`, "mysql"],
    ["single-quoted MySQL flag and value", `sshpass -e "mysql" '-p${pw}'`, "mysql"],
    [
      "quoted flag and executable path",
      `sshpass -e '/opt/mysql/bin/mysql' "-p${pw}"`,
      "/opt/mysql/bin/mysql",
    ],
    [
      "quoted sshpass flag with a separate value",
      `sshpass '-p' ${pw} ssh -p 2222 host`,
      "ssh -p 2222 host",
    ],
    ["quoted MySQL flag with an attached value", `mysql '-p'${pw} app`, "app"],
    [
      "quoted nested sshpass flag and value",
      `sshpass -e "sshpass" "-p${pw}" ssh -p 2222 host`,
      "ssh -p 2222 host",
    ],
  ])("masks a quoted password flag for %s", (_name, input, preserved) => {
    const result = redactText(input).text;
    expect.soft(result).not.toContain(pw);
    expect(result).toContain(preserved);
  });

  const passwordTail = "dbtail87";
  it.each([
    [
      "env assignment before a quoted option",
      `env DB=mysql sshpass "-p" ${pw} ssh -p 2222 host`,
      [pw],
      ["env DB=mysql sshpass", "ssh -p 2222 host"],
    ],
    [
      "env assignment before an unquoted option",
      `env DB=mysql sshpass -p ${pw} ssh -p 2222 host`,
      [pw],
      ["env DB=mysql sshpass", "ssh -p 2222 host"],
    ],
    [
      "escaped prompt and password options in a shell wrapper",
      String.raw`sh -c "sshpass \"-P\" \"Enter password:\" \"-p\" ${pw} ssh host"`,
      [pw],
      ["Enter password:", "ssh host"],
    ],
    [
      "escaped quotes and an attached password tail before an SSH command",
      String.raw`mysql "-p\"${second}\"${passwordTail}" && ssh -p 2222 host`,
      [second, passwordTail],
      ["mysql", "ssh -p 2222 host"],
    ],
  ] as const)(
    "masks every fragment of a quoted password flag for %s",
    (_name, input, secrets, readable) => {
      const redacted = redactText(input).text;
      const excerpt = localLine(input) ?? "";
      for (const [source, output] of [
        ["redactText", redacted],
        ["localLine", excerpt],
      ] as const) {
        for (const secret of secrets) expect.soft(output, source).not.toContain(secret);
        for (const text of readable) expect.soft(output, source).toContain(text);
      }
      expect.soft(redactText(redacted).text).toBe(redacted);
      expect(localLine(excerpt)).toBe(excerpt);
    },
  );

  it.each([
    ["bare MySQL prompt", 'sshpass -e "mysql" "-p" app'],
    ["bare mysqldump prompt", "mysqldump '-p' app"],
    ["MySQL password reference", 'mysql "-p$DB_PASS" app'],
    ["nested sshpass password reference", 'sshpass -e "sshpass" \'-p\' "$SSH_PW" ssh -p 2222 host'],
    ["nested SSH port", 'sshpass -e "ssh" "-p" 2222 host'],
    [
      "nested SSH port after a directory ending in a space",
      'sshpass -e "My Tools /bin/ssh" -p 2222 host',
    ],
  ])("keeps %s readable next to a quoted password flag", (_name, input) => {
    expect(redactText(input).text).toBe(input);
  });

  it.each([
    ["bare mysql -p", 'sshpass -e "mysql" -p app'],
    ["bare mysqldump -p", "sshpass -e '/opt/bin/mysqldump' -p app"],
    ["mysql password reference", 'sshpass -e "mysql" -p"$DB_PASS" app'],
    ["mysqldump password reference", "sshpass -e '/opt/bin/mysqldump' -p$DB_PASS app"],
    ["sshpass password reference", 'sshpass -e "sshpass" -p "$SSH_PW" ssh -p 2222 host'],
    [
      "database after bare -p on a path with spaces",
      'sshpass -e "/opt/mysql client/bin/mysql" -p app',
    ],
    [
      "password reference on a path with a mysql directory",
      'sshpass -e "/opt/mysql/bin/mysql" -p"$DB_PASS" app',
    ],
    ["SSH port on a relative path with spaces", 'sshpass -e "My Tools/bin/ssh" -p 2222 host'],
  ])("keeps %s readable with a quoted executable", (_name, input) => {
    expect(redactText(input).text).toBe(input);
  });

  it("keeps an ordinary SSH port readable", () => {
    const ssh = "ssh -p 2222 host";
    expect(redactText(ssh).text).toBe(ssh);
    expect(redactText(`sshpass -p ${pw} ${ssh}`).text).toBe(`sshpass -p ${mask} ${ssh}`);
  });
});

describe("shell password options", () => {
  const mask = maskMarker("sensitive-value");
  const ssh = "ssh -p 2222 fixture";
  const attachedPort = "ssh -p2222 fixture";

  it("keeps an attached SSH port readable without sshpass", () => {
    expect(redactText(attachedPort).text).toBe(attachedPort);
    expect(localLine(attachedPort)).toBe(attachedPort);
  });

  it("masks the entire mixed-quote sshpass password in a Bash summary", () => {
    const command = String.raw`sshpass -p \'orchid" indigo" ${ssh}`;
    const { events } = mapCoreHook(
      {
        hook_event_name: "PreToolUse",
        session_id: "fixture-session",
        tool_name: "Bash",
        tool_use_id: "fixture-tool",
        tool_input: { command },
      },
      {
        projectId: "fixture-project",
        sourceEventId: "fixture-event",
        receivedAt: "2026-12-24T00:00:00Z",
        late: false,
      },
    );
    const started = events.find((event) => event.type === "tool_call.started");
    const summary = started?.payload.summary;
    expect(summary).toContain(mask);
    expect.soft(summary).toContain(ssh);
    expect.soft(summary).not.toContain("orchid");
    expect(summary).not.toContain("indigo");
  });

  it.each([
    ["ANSI-C quoting", "mysql $'-porchid' fixture"],
    ["bundled flags", "mysql -Nporchid fixture"],
    ["an escaped hyphen", String.raw`mysql \-porchid fixture`],
    ["a separately quoted long option name", "mysql '--password'=orchid fixture"],
    ["a quoted short option letter", "mysql -'p'orchid fixture"],
  ])("masks an attached MySQL password with %s", (_name, command) => {
    for (const [surface, output] of [
      ["shared scanner", redactText(command).text],
      ["local excerpt", localLine(command)],
    ]) {
      expect.soft(output, surface).not.toContain("orchid");
      expect.soft(output, surface).toContain(mask);
      expect.soft(output, surface).toContain(" fixture");
    }
  });

  it.each([
    [
      "MySQL in a double-quoted script joined to a password",
      'sh -c "mysql -p"orchid73" fixture"',
      ["orchid73"],
      " fixture",
    ],
    [
      "MySQL in a single-quoted script joined to a password",
      "sh -c 'mysql -p'orchid73' fixture'",
      ["orchid73"],
      " fixture",
    ],
    [
      "Docker with a quoted -p",
      'docker login "-p" orchid73 registry.test',
      ["orchid73"],
      " registry.test",
    ],
    [
      "Podman with a quoted -p",
      'podman login "-p" orchid73 registry.test',
      ["orchid73"],
      " registry.test",
    ],
    [
      "Docker with a double-quoted -p joined to its value",
      'docker login "-p"orchid73 registry.test',
      ["orchid73"],
      " registry.test",
    ],
    [
      "Podman with a single-quoted -p joined to its value",
      "podman login '-p'orchid73 registry.test",
      ["orchid73"],
      " registry.test",
    ],
    [
      "MySQL in an SSH remote command with a spaced password",
      String.raw`ssh host "mysql -p\"orchid indigo\" app"`,
      ["orchid", "indigo"],
      " app",
    ],
    [
      "MySQL in a command substitution inside a double-quoted script",
      'sh -c "echo $(mysql -p"orchid73" fixture)"',
      ["orchid73"],
      " fixture",
    ],
  ] as const)("masks shell passwords for %s", (_name, command, markers, readable) => {
    for (const [surface, output] of [
      ["shared scanner", redactText(command).text],
      ["local excerpt", localLine(command)],
    ] as const) {
      for (const marker of markers) expect.soft(output, surface).not.toContain(marker);
      expect.soft(output, surface).toContain(mask);
      expect.soft(output, surface).toContain(readable);
    }
  });

  it.each([
    [
      "a quoted Bash executable",
      String.raw`"bash" -c "mysql -p\"orchid indigo\" app"`,
      ["orchid", "indigo"],
      ['"bash" -c', "mysql -p", " app"],
    ],
    [
      "an eval-wrapped registry login",
      String.raw`eval "docker login -u ci -p \"orchid indigo\" registry.test"`,
      ["orchid", "indigo"],
      ["eval", "docker login -u ci", " registry.test"],
    ],
    [
      "a quoted Bash -c option in docker exec",
      `docker exec ci bash "-c" 'docker login -p orchid73 registry.test'`,
      ["orchid73"],
      ['docker exec ci bash "-c"', "docker login", " registry.test"],
    ],
    [
      "an SSH remote command with a bundled port option",
      String.raw`ssh -vp 2222 host "mysql -p\"orchid indigo\" app"`,
      ["orchid", "indigo"],
      ["ssh -vp 2222 host", "mysql -p", " app"],
    ],
    [
      "a quoted SSH executable",
      String.raw`"ssh" -p 2222 host "mysql -p\"orchid indigo\" app"`,
      ["orchid", "indigo"],
      ['"ssh" -p 2222 host', "mysql -p", " app"],
    ],
  ] as const)("masks wrapped shell passwords for %s", (_name, command, fragments, readable) => {
    const redacted = redactText(command).text;
    const excerpt = localLine(command);
    for (const [surface, output] of [
      ["shared scanner", redacted],
      ["local excerpt", excerpt],
    ] as const) {
      for (const fragment of fragments) expect.soft(output, surface).not.toContain(fragment);
      for (const argument of readable) expect.soft(output, surface).toContain(argument);
      expect.soft(output, surface).toContain(mask);
    }
    expect.soft(redactText(redacted).text).toBe(redacted);
    expect(localLine(excerpt)).toBe(excerpt);
  });

  it.each([
    [
      "eval with a generic CLI and --password=",
      String.raw`eval "example --password=\"orchid indigo\" host.test"`,
    ],
    [
      "eval with a generic CLI and --password",
      String.raw`eval "example --password \"orchid indigo\" host.test"`,
    ],
    [
      "eval with Docker and --password=",
      String.raw`eval "docker login --password=\"orchid indigo\" host.test"`,
    ],
    [
      "eval with Docker and --password",
      String.raw`eval "docker login --password \"orchid indigo\" host.test"`,
    ],
    [
      "eval with MySQL and --password=",
      String.raw`eval "mysql --password=\"orchid indigo\" host.test"`,
    ],
    [
      "eval with MySQL and --password",
      String.raw`eval "mysql --password \"orchid indigo\" host.test"`,
    ],
    ["sh -c with --password=", String.raw`sh -c "example --password=\"orchid indigo\" host.test"`],
    [
      "SSH with --password",
      String.raw`ssh jump.test "example --password \"orchid indigo\" host.test"`,
    ],
  ])("keeps the host after a wrapped password in %s", (_name, command) => {
    const redacted = redactText(command).text;
    const excerpt = localLine(command);
    for (const [surface, output] of [
      ["shared scanner", redacted],
      ["local excerpt", excerpt ?? ""],
    ] as const) {
      expect.soft(output, surface).not.toContain("orchid");
      expect.soft(output, surface).not.toContain("indigo");
      expect.soft(output, surface).toContain(mask);
      expect.soft(output, surface).toContain(" host.test");
    }
    expect.soft(redactText(redacted).text, "second shared scan").toBe(redacted);
    expect(localLine(excerpt), "second local excerpt").toBe(excerpt);
  });

  it.each([
    ["SSH port", 'ssh "-p"2222 host'],
    ["database argument after a bare MySQL -p", `sh -c "mysql -p"' fixture'`],
    ["registry argument", 'docker login "registry."test'],
  ])("keeps the joined %s readable", (_name, command) => {
    expect.soft(redactText(command).text).toBe(command);
    expect(localLine(command)).toBe(command);
  });

  describe.each([
    ["prompt", "-P mysql", "-P mysql"],
    ["file name", "-f mysql", "-f mysql"],
    ["password", "-p mysql", `-p ${mask}`],
  ])("sshpass with mysql as its %s", (_name, argument, maskedArgument) => {
    it.each([attachedPort, ssh])("keeps the SSH port readable in %s", (command) => {
      const input = `sshpass ${argument} ${command}`;
      const expected = `sshpass ${maskedArgument} ${command}`;
      expect.soft(redactText(input).text).toBe(expected);
      expect(localLine(input)).toBe(expected);
    });

    it("masks the same digits as a password on the nested MySQL command", () => {
      const input = `sshpass ${argument} mysql -p2222 fixture`;
      const expected = `sshpass ${maskedArgument} mysql -p${mask} fixture`;
      expect.soft(redactText(input).text).toBe(expected);
      expect(localLine(input)).toBe(expected);
    });
  });
});

describe("M7.12 G-4: name and value pair with properties between", () => {
  it.each([
    ["type between", `{"name":"DB_PASSWORD","type":"secure","value":"${pw}"}`],
    [
      "spaced, two properties between",
      `{"name": "DB_PASSWORD", "a": 1, "b": "x", "value": "${pw}"}`,
    ],
    ["multi-line", `{\n "name": "API_PASSWORD",\n "type": "secure",\n "value": "${pw}"\n}`],
    [
      "in an array of settings",
      `[{"name":"OK","value":"v"},{"name":"DB_PASSWORD","type":"secure","value":"${pw}"}]`,
    ],
  ])("masks %s", (_name, input) => {
    expectMasked(input, pw);
  });

  it("does not carry a name across objects to a later value", () => {
    const input = `{"name":"DB_PASSWORD"}, {"type":"t","value":"plainvalue"}`;
    expect(redactText(input).text).toBe(input);
  });

  it("leaves a non-sensitive name with a distant value readable", () => {
    const input = `{"name":"REGION","type":"plain","value":"eu-west-1"}`;
    expect(redactText(input).text).toBe(input);
  });
});

describe("M7.12 #215: keys after a hyphen", () => {
  const filler = "a-".repeat(150); // 300 chars joined by dashes, low entropy
  const anthropic = ["sk", "-ant-", "api03-", chars(40, B62, 41)].join("");
  const anthropicLower = ["sk", "-ant-", "api03-", "abc".repeat(10)].join("");
  const jwtLow = ["ey", "Jaaaaa.", "ey", "Jaaaaa.", "aaaaaa"].join("");
  const openai = ["sk", "-", chars(30, B62, 42)].join("") + "7";
  const slackLower = ["xo", "xb-", "1234567890", "12-", chars(24, LOWER, 43)].join("");
  const jwt = [
    "ey",
    "JhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
    ".",
    "ey",
    "JzdWIiOiJ0ZXN0LXVzZXIiLCJpYXQiOjB9",
    ".",
    chars(43, B62, 44),
  ].join("");

  it.each([
    ["sk-ant after a long dash run", `${filler}${anthropic}`, anthropic],
    ["sk- after a long dash run", `${filler}${openai}`, openai],
    ["xoxb lowercase after a long dash run", `${filler}${slackLower}`, slackLower],
    ["jwt after a long dash run", `${filler}${jwt}`, jwt],
    ["x-sk-ant- lowercase body", `x-${anthropicLower}`, anthropicLower],
    ["x-sk- with a 20+ char body", `x-${openai}`, openai],
    ["x-xoxb- lowercase body", `x-${slackLower}`, slackLower],
    ["low-entropy jwt after a hyphen", `x-${jwtLow}`, jwtLow],
    ["low-entropy jwt after a long dash run", `${filler}${jwtLow}`, jwtLow],
    ["low-entropy x-sk- body", `x-${["sk", "-"].join("")}${"ab1".repeat(8)}`, "ab1".repeat(8)],
  ])("masks %s", (_name, input, secret) => {
    expectMasked(input, secret);
  });

  it.each([
    ["task-sk-1", "task-sk-1"],
    ["risk-assessment", "risk-assessment"],
    ["x-sk- with a short body", "x-sk-short1"],
    ["x-sk- with a 19 char body", `x-sk-${"a1".repeat(9)}b`],
    ["sk- word in a hyphen list", "disk-sk-backup-sk-restore-notes"],
    ["x-sk-ant- with a short body", "x-sk-ant-abc123"],
    ["x-xoxb- with a short body", "x-xoxb-abc"],
    ["eyJ word after a hyphen, no dots", "my-eyJab-notes"],
    ["ordinary hyphenated prose", "well-known state-of-the-art risk-averse task-runner"],
  ])("leaves %s readable", (_name, input) => {
    const result = redactText(input);
    expect(result.text).toBe(input);
    expect(result.spans).toEqual([]);
  });
});

describe("M7.12 linear-time guard", () => {
  const n = 100_000;
  const bound = 2000; // generous: linear scans take tens of ms, quadratic ones tens of seconds
  const cases: Array<[string, string]> = [
    ["quoted docker repeats", `docker "login" `.repeat(n / 16)],
    ["unclosed quoted sh -c docker", `sh -c 'docker `.repeat(n / 15)],
    ["nested quotes with docker", `sh -c "sh -c 'docker login -p `.repeat(n / 30)],
    ["docker inside many quoted words", `sh -c 'docker exec x' `.repeat(n / 22)],
    ["mysql with huge word count", `mysql ${"w ".repeat(n / 2)}`],
    ["mysql repeated, long", "mysql a b c ".repeat(n / 12)],
    ["mysqldump -p repeats", "mysqldump -p ".repeat(n / 13)],
    ["sshpass with huge word count", `sshpass ${"w ".repeat(n / 2)}`],
    ["sshpass repeats", "sshpass x ".repeat(n / 10)],
    ["pairs with many properties between", `{"name":"A_PASS"${',"k":1'.repeat(n / 8)}}`],
    ["name then many keys, repeated", '{"name":"A_PASS","k":1,'.repeat(n / 24)],
    ["names with typed gaps", '{"name":"A_PASS","type":"t",'.repeat(n / 27)],
    ["dash runs", "a-".repeat(n / 2)],
    ["x-sk- repeats", "x-sk-".repeat(n / 5)],
    ["dash then sk-ant- repeats", "-sk-ant-".repeat(n / 8)],
    ["dash then xoxb- repeats", "-xoxb-".repeat(n / 6)],
    ["dash then eyJ repeats", "-eyJa.".repeat(n / 6)],
    ["dash then eyJ eyJ repeats", "-eyJaaaaa.eyJaaaaa".repeat(n / 18)],
    ["one long dash run with sk- inside", `${"sk-".repeat(n / 6)}${"-a".repeat(n / 4)}`],
  ];

  it.each(cases)("%s finishes quickly", (_name, input) => {
    const started = performance.now();
    redactText(input);
    expect(performance.now() - started).toBeLessThan(bound);
  });
});

// Security review findings (H1, M1, M2, L1, L2, L4). Fake secrets only.
describe("M7.12 review H1: quoted argument before -p inside a quoted inner command", () => {
  it.each([
    [
      "double-quoted user in single-quoted sh -c",
      `docker exec r sh -c 'docker login -u "bob" -p ${pw} reg'`,
    ],
    ["single-quoted user in double-quoted sh -c", `sh -c "docker login -u 'bob' -p ${pw} reg"`],
    ["quoted registry in bash -lc podman", `ssh h bash -lc 'podman login "reg.io" -p ${pw}'`],
    [
      "guard: -p before the quoted word",
      `docker exec r sh -c 'docker login -p ${pw} -u "bob" reg'`,
    ],
  ])("masks %s", (_name, input) => {
    expectMasked(input, pw);
  });
});

describe("M7.12 review M1: escaped quote run", () => {
  const bound = 2000;
  it.each([["50k escaped quotes", '"' + '\\"'.repeat(50000) + '"']])(
    "%s finishes quickly",
    (_name, input) => {
      const started = performance.now();
      redactText(input);
      const elapsed = performance.now() - started;
      expect(elapsed).toBeLessThan(bound);
    },
  );
});

describe("M7.12 review M2: brackets inside string values", () => {
  it.each([
    [
      "open bracket in value before name",
      `{"value":"pa[ss1234","type":"secure","name":"DB_PASSWORD"}`,
      "pa[ss1234",
    ],
    ["open bracket in hint between", `{"name":"DB_PASSWORD","hint":"[x","value":"${pw}"}`, pw],
    [
      "close brace in value before name",
      `{"value":"pa}ss1234","type":"t","name":"DB_PASSWORD"}`,
      "pa}ss1234",
    ],
  ])("masks %s", (_name, input, secret) => {
    expectMasked(input, secret);
  });
});

describe("M7.12 review L1: non-quote name values with distinct non-ASCII chars", () => {
  it("finishes quickly", () => {
    const input = Array.from(
      { length: 20000 },
      (_, i) => `"name":${String.fromCharCode(0x4e00 + i)},`,
    ).join("");
    const started = performance.now();
    redactText(input);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe("M7.12 review L2: CRLF after a line continuation", () => {
  it("masks -p on the continued line", () => {
    expectMasked(`docker login \\\r\n  -p ${pw} reg`, pw);
  });
});

describe("M7.12 review L4: docker-compatible CLIs", () => {
  it.each([
    ["nerdctl", `nerdctl login -p ${pw} reg`],
    ["finch", `finch login -p ${pw} reg`],
  ])("masks %s login -p", (_name, input) => {
    expectMasked(input, pw);
  });
});

describe("M7.12 round 2: stray quotes and single-quoted brackets", () => {
  it.each([
    [
      "stray double quote earlier on the line",
      `Got 5" screen: {"name":"DB_PASSWORD","type":"secure","value":"${["hunter", "2x"].join("")}"}`,
      ["hunter", "2x"].join(""),
    ],
    [
      "leading stray double quote",
      `x" {"name":"DB_PASSWORD","type":"t","value":"${["hunter", "2x"].join("")}"}`,
      ["hunter", "2x"].join(""),
    ],
    [
      "single-quoted open brace in hint",
      `{'name':'DB_PASSWORD','note':'a {b','value':'${["hunter", "2x"].join("")}'}`,
      ["hunter", "2x"].join(""),
    ],
    [
      "single-quoted close brace in value before name",
      `{'value':'${["pa}ss", "1234"].join("")}','type':'t','name':'DB_PASSWORD'}`,
      ["pa}ss", "1234"].join(""),
    ],
  ])("masks %s", (_name, input, secret) => {
    expectMasked(input, secret);
  });
});

describe("M7.12 round 2 guards: quoted inner commands", () => {
  it("masks --password= inside a quoted inner command", () => {
    const secret = ["hunter", "2x"].join("");
    expectMasked(`sh -c 'docker login --password=${secret} reg'`, secret);
  });
  it("masks -p after a CRLF continuation inside a quoted inner command", () => {
    expectMasked(`sh -c 'docker login \\\r\n  -p ${pw} reg'`, pw);
  });
});

describe("M7.12 round 3: escaped quotes inside object values", () => {
  const secret = ["hunter", "2x"].join("");
  const raw = String.raw;

  it.each([
    [
      "single-quoted hint, escaped apostrophe before a close brace",
      raw`{'name':'DB_PASSWORD','hint':'can\'t }','value':'${secret}'}`,
    ],
    [
      "double-quoted hint, escaped quotes around a close brace",
      raw`{"name":"DB_PASSWORD","hint":"say \"}\" ok","value":"${secret}"}`,
    ],
    [
      "single-quoted hint, escaped apostrophe before a close bracket",
      raw`{'name':'DB_PASSWORD','hint':'it\'s ]','value':'${secret}'}`,
    ],
    [
      "double-quoted hint, escaped quote before a close bracket",
      raw`{"name":"DB_PASSWORD","hint":"a\"]","value":"${secret}"}`,
    ],
    [
      "single-quoted value before the name, escaped apostrophe and brace",
      raw`{'value':'${secret}','hint':'can\'t }','name':'DB_PASSWORD'}`,
    ],
    [
      "double-quoted value before the name, escaped quote and brace",
      raw`{"value":"${secret}","hint":"say \"}\" ok","name":"DB_PASSWORD"}`,
    ],
    [
      "single-quoted key holding an escaped apostrophe and brace",
      raw`{'k\'}':1,'name':'DB_PASSWORD','value':'${secret}'}`,
    ],
    [
      "double-quoted key holding an escaped quote and brace",
      raw`{"k\"}":1,"name":"DB_PASSWORD","value":"${secret}"}`,
    ],
  ])("masks %s", (_name, input) => {
    expectMasked(input, secret);
  });

  it.each([
    ["single", raw`{'name':'DB_PASSWORD','hint':'a\\','value':'${secret}'}`],
    ["double", raw`{"name":"DB_PASSWORD","hint":"a\\","value":"${secret}"}`],
  ])("guard: an escaped backslash before the closing %s quote still closes it", (_n, input) => {
    expectMasked(input, secret);
  });
});

describe("M7.12 re-review: escaped quotes around a spaced password inside sh -c", () => {
  const spaced = "hunter 2";
  const q = String.raw`\"`;
  const noPart = (text: string) => {
    expect(text).not.toContain("hunter");
    expect(text).not.toMatch(/(^|[^A-Za-z0-9])2(?![0-9])\s*(\\"|'|reg|$)/);
  };

  it.each([
    ["docker -p, escaped double quotes", `sh -c "docker login -p ${q}${spaced}${q} reg"`],
    [
      "docker --password, escaped double quotes",
      `sh -c "docker login --password ${q}${spaced}${q} reg"`,
    ],
    [
      "docker --password=, escaped double quotes",
      `sh -c "docker login --password=${q}${spaced}${q} reg"`,
    ],
    ["podman -p, escaped double quotes", `sh -c "podman login -p ${q}${spaced}${q} reg"`],
    [
      "podman --password, escaped double quotes",
      `sh -c "podman login --password ${q}${spaced}${q} reg"`,
    ],
    [
      "podman --password=, escaped double quotes",
      `sh -c "podman login --password=${q}${spaced}${q} reg"`,
    ],
    ["docker -p, single quotes inside double", `sh -c "docker login -p '${spaced}' reg"`],
    [
      "docker --password, single quotes inside double",
      `sh -c "docker login --password '${spaced}' reg"`,
    ],
    [
      "docker --password=, single quotes inside double",
      `sh -c "docker login --password='${spaced}' reg"`,
    ],
    ["mysql attached -p, escaped double quotes", `sh -c "mysql -p${q}${spaced}${q} db"`],
    ["mysql attached -p, single quotes inside double", `sh -c "mysql -p'${spaced}' db"`],
  ])("masks every part of the password: %s", (_name, input) => {
    const result = redactText(input);
    noPart(result.text);
    expect(result.spans.length).toBeGreaterThan(0);
  });

  it("masks the second word of the password, not only the first", () => {
    const input = `sh -c "docker login -p ${q}hunter zq9${q} reg"`;
    const result = redactText(input);
    expect(result.text).not.toContain("hunter");
    expect(result.text).not.toContain("zq9");
  });

  it.each([
    ["docker -p", `sh -c "docker login -p ${q}${spaced}${q} reg"`],
    ["docker --password=", `sh -c "docker login --password=${q}${spaced}${q} reg"`],
    ["single inside double", `sh -c "docker login -p '${spaced}' reg"`],
  ])("guard: the argument after the password stays readable: %s", (_name, input) => {
    expect(redactText(input).text).toContain("reg");
  });

  it("guard: an unbalanced escaped quote does not mask past the end of its segment", () => {
    const input = `sh -c "docker login -p ${q}hunter 2 reg"; echo after-marker ${"word ".repeat(40)}tail-marker`;
    const text = redactText(input).text;
    expect(text).toContain("after-marker");
    expect(text).toContain("tail-marker");
  });

  it("guard: an unbalanced escaped quote does not mask the next line", () => {
    const input = `sh -c "docker login -p ${q}hunter 2 reg\nnext-line-marker ${"word ".repeat(40)}"`;
    expect(redactText(input).text).toContain("next-line-marker");
  });
});

// roborev 7048: shell operators inside escaped quotes are literal, and a second pass is a no-op.
describe("M7.12 roborev 7048", () => {
  const pw = ["hunter", "&", "tail"].join(" ");
  it.each([
    ["ampersand", `sh -c "docker login -p \\"${pw}\\" reg"`],
    ["semicolon", `sh -c "docker login -p \\"hunter;tail9\\" reg"`],
    ["pipe", `sh -c "podman login --password \\"hunter|tail9\\" reg"`],
  ])("masks a password containing a shell operator inside escaped quotes (%s)", (_n, input) => {
    const out = redactText(input).text;
    expect(out).not.toContain("hunter");
    expect(out).not.toContain("tail");
    expect(out).toContain(" reg");
  });

  it.each([
    `sh -c "docker login -p \\"hunter 2\\" reg"`,
    `sh -c "docker login -p \\"hunter2x\\" reg"`,
  ])("is idempotent on %s", (input) => {
    const once = redactText(input).text;
    expect(redactText(once).text).toBe(once);
  });
});
