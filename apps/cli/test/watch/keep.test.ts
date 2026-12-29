// `taskville watch on --keep` (M12.10), against a real engine, a little relay and a service manager
// of the test's own: what is written is what was shown, after a yes only; the kept publisher waits
// for an engine; `watch off` takes all of it away. No real service manager is ever asked: the
// commands go to the fake one, and every file lives in a temporary home.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { listPath } from "../../src/commands/install-files.ts";
import { sharing } from "../../src/watch/state.ts";
import { tempDir } from "../helpers.ts";
import { machinePass, spellings } from "./helpers.ts";
import {
  account,
  alone,
  cleanup,
  GID,
  group,
  openToGroup,
  posix,
  quiet,
  type Rig,
  rig,
  WAIT,
} from "./keep-rig.ts";

// Every other test of access lists answers for `ls` itself, so this one asks the real one.
it.skipIf(process.platform !== "linux")("gets from `ls` a mode it can read", () => {
  const dir = tempDir("taskville-keep-");
  cleanup.push(() => dir.remove());
  const file = join(dir.path, "file");
  writeFileSync(file, "");
  chmodSync(file, 0o664);
  expect(listPath(file)).toMatch(/^-rw-rw-r--[ .]/);
});

posix("watch on --keep", { timeout: 60_000 }, () => {
  it("shows the whole files and the commands, and writes nothing without a yes", async () => {
    const at = await rig();
    let asked = "";
    const command = at.keep({
      confirm: async (question) => {
        await quiet(300);
        asked = question;
        at.nothingWritten();
        return false;
      },
    });
    expect(await command.done).toBe(1);
    expect(asked).toMatch(/after a restart/);
    expect(asked).toContain(at.relay.url);
    expect(command.said.out).toContain("[Service]\nExecStart=");
    expect(command.said.out).toContain("systemctl --user daemon-reload\n");
    at.nothingWritten();
    expect(at.relay.received).toEqual([]);
  });

  it("writes nothing without a terminal, or where it is stopped at the question", async () => {
    const at = await rig();
    const refused = at.keep({ confirm: undefined });
    expect(await refused.done).toBe(1);
    expect(refused.said.err).toMatch(/--yes/);
    at.nothingWritten();
    const stopped = at.keep({
      confirm: () => Promise.reject(new DOMException("synthetic", "AbortError")),
    });
    expect(await stopped.done).toBe(130);
    at.nothingWritten();
  });

  it("writes exactly what it showed, runs exactly the commands it showed, and shares", async () => {
    const at = await rig();
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(0);
    const unit = readFileSync(at.unit(), "utf8");
    const record = readFileSync(join(at.engine.home, "watch-keep.json"), "utf8");
    expect(command.said.out).toContain(`${at.unit()} (mode 0600):\n${unit}`);
    expect(command.said.out).toContain(`watch-keep.json (mode 0600):\n${record}`);
    expect(statSync(at.unit()).mode & 0o777).toBe(0o600);
    expect(statSync(join(at.engine.home, "watch-keep.json")).mode & 0o777).toBe(0o600);
    const name = at.unitNames()[0] as string;
    expect(name).toMatch(/^taskville-watch-[a-z0-9-]+\.service$/);
    expect(
      at.manager.calls.filter(
        (c) => c[0] === "systemctl" && c[2] !== "show-environment" && c[2] !== "is-active",
      ),
    ).toEqual([
      ["systemctl", "--user", "daemon-reload"],
      ["systemctl", "--user", "enable", name],
      ["systemctl", "--user", "restart", name],
    ]);
    for (const c of ["daemon-reload", `enable ${name}`, `restart ${name}`]) {
      expect(command.said.out).toContain(`  systemctl --user ${c}\n`);
    }
    expect(unit).toContain(
      `ExecStart="${at.node}" "--max-semi-space-size=8" "${at.script}" "watch" "run" "--home" "${at.engine.home}"`,
    );
    expect(sharing(at.engine.home)).toBeDefined();
    await vi.waitFor(() => expect(at.relay.states().length).toBeGreaterThan(0), WAIT);
    // Over TLS, the bytes that were shown, under the key.
    expect(command.said.out.split("\n")).toContain(at.relay.states()[0]);
    expect(at.relay.received[0]?.headers.authorization).toBe(`Bearer ${at.key}`);
    expect(command.said.out).toMatch(/comes back by itself/);
  });

  it("puts no key and no pass into a file, a command or what it says", async () => {
    const at = await rig({ key: false });
    const key = at.key;
    const command = at.keep({ readSecret: async () => key });
    expect(await command.done).toBe(0);
    const all = [
      readFileSync(at.unit(), "utf8"),
      readFileSync(join(at.engine.home, "watch-keep.json"), "utf8"),
      JSON.stringify(at.manager.calls),
      command.said.out,
      command.said.err,
      at.manager.service?.said.out,
      at.manager.service?.said.err,
    ].join("\n");
    for (const spelling of spellings(key)) expect(all).not.toContain(spelling);
    // And none of the pass, where the stored line has one.
    const pass = machinePass();
    expect(all).not.toContain(pass.secret);
  });

  it("says when lingering is off what turning it on would do, and leaves that to the owner", async () => {
    const at = await rig();
    const off = at.keep({ confirm: async () => false });
    await off.done;
    expect(off.said.out).toMatch(/loginctl enable-linger/);
    expect(off.said.out).toMatch(/does not run it/);
    at.manager.linger = "yes";
    const on = at.keep({ confirm: async () => false });
    await on.done;
    expect(on.said.out).not.toMatch(/enable-linger/);
    expect(at.manager.calls.flat()).not.toContain("enable-linger");
  });

  it("writes nothing where no service manager answers", async () => {
    const at = await rig();
    at.manager.refuses = (argv) => argv[0] === "systemctl";
    const confirm = vi.fn(async () => true);
    const command = at.keep({ confirm });
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/nothing was written/);
    expect(confirm).not.toHaveBeenCalled();
    at.nothingWritten();
  });

  it.each([
    [
      "refuses a command",
      (at: Awaited<ReturnType<typeof rig>>) => {
        at.manager.refuses = (argv) => argv[2] === "enable";
      },
    ],
    [
      "starts nothing that shares",
      (at: Awaited<ReturnType<typeof rig>>) => {
        at.manager.startsNothing = true;
      },
    ],
  ])("takes it all away again where the service manager %s", async (_, broken) => {
    const at = await rig();
    broken(at);
    const command = at.keep();
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/nothing is kept/);
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
    const links = join(at.units, "default.target.wants");
    expect(existsSync(links) ? readdirSync(links) : []).toEqual([]);
    expect(sharing(at.engine.home)).toBeUndefined();
  });

  it("takes it all away again where it is stopped while the service starts", async () => {
    const at = await rig();
    at.manager.startsNothing = true;
    const command = at.keep();
    await vi.waitFor(
      () => expect(at.manager.calls.some((c) => c[2] === "restart")).toBe(true),
      WAIT,
    );
    expect(await command.stop()).toBe(130);
    expect(command.said.err).toBe("Nothing is shared.\n");
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
  });

  it("leaves a unit that was changed while it tried, and says how to remove it", async () => {
    const at = await rig();
    at.manager.startsNothing = true;
    const command = at.keep();
    await vi.waitFor(
      () => expect(at.manager.calls.some((c) => c[2] === "restart")).toBe(true),
      WAIT,
    );
    const unit = at.unit();
    writeFileSync(unit, "mine\n");
    expect(await command.stop()).toBe(130);
    expect(command.said.err).toContain(`  rm ${unit}\n`);
    expect(readFileSync(unit, "utf8")).toBe("mine\n");
    expect(at.manager.calls.map((c) => c[2])).not.toContain("disable");
    expect(at.kept()).toBeUndefined();
  });

  it("does not write beside what an earlier one wrote elsewhere", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    await at.manager.service?.stop();
    const before = at.unit();
    const moved = at.keep({
      env: { HOME: at.user.path, XDG_CONFIG_HOME: join(at.user.path, "x") },
    });
    expect(await moved.done).toBe(1);
    expect(moved.said.err).toContain(join(at.engine.home, "watch-keep.json"));
    expect(moved.said.err).toMatch(/watch off/);
    expect(existsSync(join(at.user.path, "x"))).toBe(false);
    expect(existsSync(before)).toBe(true);
  });

  it("refuses a home that another account may write to, and writes nothing", async () => {
    const at = await rig();
    chmodSync(at.engine.home, 0o770);
    cleanup.push(() => chmodSync(at.engine.home, 0o700));
    const command = at.keep();
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/writable by group or other/);
    at.nothingWritten();
  });

  it.each([
    ["the folder of Node", (at: Rig) => dirname(at.node), 0o775],
    ["Node itself", (at: Rig) => at.node, 0o775],
    ["the folder of Taskville", (at: Rig) => dirname(at.script), 0o757],
    ["Taskville itself", (at: Rig) => at.script, 0o664],
  ])("refuses where another account could replace %s", async (_, what, mode) => {
    const at = await rig();
    const path = what(at);
    chmodSync(path, mode);
    const confirm = vi.fn(async () => true);
    const command = at.keep({ confirm });
    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`chmod go-w ${path}`);
    expect(command.said.err.trim().split("\n")).toHaveLength(1);
    expect(confirm).not.toHaveBeenCalled();
    at.nothingWritten();
  });

  it.each([
    ["nobody", ""],
    ["only this account", "me"],
  ])("takes a checkout its own group may write, where the group lists %s", async (_, members) => {
    const at = await rig();
    Object.assign(at.system, alone(), { group: group(0) + group(GID, members) });
    openToGroup(at);
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(0);
    expect(command.said.err).toBe("");
    expect(await at.status()).toMatch(/comes back by itself/);
  });

  it.each([
    ["lists another account", { group: group(GID, "me,you") }],
    ["has another account with it as its own", { passwd: alone().passwd + account("he", 4, GID) }],
    ["is listed twice, once with another account", { group: group(GID) + group(GID, "you") }],
    ["is not in /etc/group", { group: group(0) }],
    ["cannot be looked up: no /etc/group", { group: undefined }],
    ["cannot be looked up: no /etc/passwd", { passwd: undefined }],
    ["belongs to an account that is not in /etc/passwd", { passwd: account("root", 0, 0) }],
  ])("counts a group as shared that %s", async (_, change) => {
    const at = await rig();
    Object.assign(at.system, alone(), change);
    chmodSync(at.script, 0o664);
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`chmod go-w ${at.script}`);
    at.nothingWritten();
  });

  it.each([
    "passwd: files sss",
    "group: files systemd\ngroup:files ldap",
    "  initgroups: winbind",
    "passwd: compat",
    "passwd: files\ngroup: files [NOTFOUND=return] sss # and more",
    "group\tfiles nis",
  ])("counts a group as shared where accounts also come from elsewhere: %j", async (nsswitch) => {
    const at = await rig();
    Object.assign(at.system, alone(), { nsswitch });
    chmodSync(at.script, 0o664);
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`chmod go-w ${at.script}`);
    at.nothingWritten();
  });

  it("takes the group for its own where only local sources are named", async () => {
    const at = await rig();
    Object.assign(at.system, alone(), {
      nsswitch: [
        "# passwd: ldap",
        "passwd:         files systemd  # sss",
        "group:          files [SUCCESS=merge] systemd",
        "initgroups:     files [ !UNAVAIL = return ]",
        "shadow:         ldap",
        "hosts:          files mdns4_minimal [NOTFOUND=return] dns",
        "",
      ].join("\n"),
    });
    chmodSync(at.script, 0o664);
    expect(await at.keep({ confirm: undefined }, ["--yes"]).done).toBe(0);
  });

  it("takes nothing that every account may write, whatever the group", async () => {
    const at = await rig();
    Object.assign(at.system, alone());
    chmodSync(at.script, 0o646);
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`chmod go-w ${at.script}`);
    at.nothingWritten();
  });

  it.each([
    ["the folder of the unit", (at: Rig) => at.units, /run chmod go-w /],
    [
      "the folder that enables it",
      (at: Rig) => join(at.units, "default.target.wants"),
      /chmod go-w /,
    ],
    ["a folder above them", (at: Rig) => join(at.user.path, ".config"), /run chmod go-w /],
  ])("writes nothing where another account could write %s", async (_, what, said) => {
    const at = await rig();
    mkdirSync(join(at.units, "default.target.wants"), { recursive: true, mode: 0o755 });
    const path = what(at);
    chmodSync(path, 0o757);
    const confirm = vi.fn(async () => true);
    const command = at.keep({ confirm });
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(said);
    expect(command.said.err).toContain(path);
    expect(confirm).not.toHaveBeenCalled();
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
  });

  it("follows a link to the folder of the unit", async () => {
    const at = await rig();
    const open = join(at.user.path, "shared");
    mkdirSync(open);
    chmodSync(open, 0o757);
    mkdirSync(dirname(at.units), { recursive: true, mode: 0o755 });
    symlinkSync(open, at.units);
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`chmod go-w ${open}`);
    expect(readdirSync(open)).toEqual([]);
  });
});
