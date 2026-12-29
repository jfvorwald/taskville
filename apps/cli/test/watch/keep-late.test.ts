// What `--keep`, `status` and `off` (M12.10) look at again, as it may have changed meanwhile.

import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { acquireLock } from "../../src/commands/serve.ts";
import type { Reply } from "./helpers.ts";
import {
  aroundItsQuestion,
  cleanup,
  posix,
  type Rig,
  rig,
  there,
  throughLink,
  WAIT,
} from "./keep-rig.ts";

posix("what is looked at again after the last prompt", { timeout: 60_000 }, () => {
  it("leaves a job of its name that came while the key was asked for", async () => {
    const at = await rig({ key: false });

    const command = at.keep({
      readSecret: async () => {
        at.manager.holding = true;
        at.manager.calls.length = 0;
        return at.key;
      },
    });

    expect(await command.done).toBe(1);
    expect(command.said.err).toContain("A service of this home's name is there");
    expect(existsSync(join(at.engine.home, "watch-key"))).toBe(false);
    expect(at.kept()).toBeUndefined();
    // It was asked whether it is there, and told nothing.
    expect(new Set(at.manager.calls.map((c) => c[2]))).toEqual(new Set(["is-active"]));
  });

  const openScript = (at: Rig) => chmodSync(at.script, 0o666);
  const changes: [string, (at: Rig) => void, RegExp][] = [
    ["Taskville", openScript, /the service runs it unattended: .*main\.ts is writable/],
    [
      "Node",
      (at) => chmodSync(at.node, 0o777),
      /the service runs it unattended: .*node is writable/,
    ],
    ["the home", (at) => chmodSync(at.engine.home, 0o777), /writable by group or other/],
    [
      "the folder of the unit",
      (at) => {
        mkdirSync(at.units, { recursive: true });
        chmodSync(at.units, 0o777);
      },
      /the service is started from there: /,
    ],
  ];

  it.each(changes)(
    "keeps nothing and stores no key where %s was opened while the key was asked for",
    async (_, open, said) => {
      const at = await rig({ key: false });
      cleanup.push(() => chmodSync(at.engine.home, 0o700));

      const command = at.keep({
        readSecret: async () => {
          open(at);
          return at.key;
        },
      });

      expect(await command.done).toBe(1);
      expect(command.said.err).toMatch(said);
      expect(existsSync(join(at.engine.home, "watch-key"))).toBe(false);
      expect(at.kept()).toBeUndefined();
      expect(at.unitNames()).toEqual([]);
      expect(at.manager.service).toBeUndefined();
    },
  );

  it.each(changes)(
    "keeps nothing where %s was opened while the question stood",
    async (_, open, said) => {
      const at = await rig();
      cleanup.push(() => chmodSync(at.engine.home, 0o700));

      const command = at.keep({
        confirm: async () => {
          open(at);
          return true;
        },
      });

      expect(await command.done).toBe(1);
      expect(command.said.err).toMatch(said);
      expect(at.kept()).toBeUndefined();
      expect(at.unitNames()).toEqual([]);
      expect(at.manager.service).toBeUndefined();
    },
  );
});

it.skipIf(process.platform === "win32").each([
  ["mine.service"],
  // Of the form `--keep` writes, and another home's.
  ["taskville-watch-other-0123abcd.service"],
])("takes no other file for its own where the record names %s", async (other) => {
  const at = await rig();
  expect(await at.keep().done).toBe(0);
  const unit = at.unit();
  const link = at.wants();
  const named = join(at.units, other);
  writeFileSync(named, "mine\n");
  const record = join(at.engine.home, "watch-keep.json");
  writeFileSync(record, JSON.stringify({ ...at.kept(), file: named }), { mode: 0o600 });
  at.manager.calls.length = 0;

  const status = await at.status();
  const off = at.watch(["off"]);

  expect(await off.done).toBe(1);
  for (const text of [status, off.said.out]) {
    expect(text).toContain(named);
    expect(text).toContain("which is not a file that `--keep` writes");
  }
  // The yes is taken back, and the files stay: the one under this home's name is named too.
  expect(at.kept()).toBeUndefined();
  expect(readFileSync(named, "utf8")).toBe("mine\n");
  expect([there(unit), there(link)]).toEqual([true, true]);
  expect(off.said.out).toContain(unit);
  expect(at.manager.calls.filter((c) => c[2] === "disable" || c[2] === "stop")).toEqual([]);
});

posix("the link that enables it, pointed elsewhere by hand", { timeout: 60_000 }, () => {
  /** Kept, and then the link made to lead to `name` beside the unit. */
  async function repointed(name: string) {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    const unit = at.unit();
    const link = at.wants();
    const target = join(at.units, name);
    rmSync(link);
    symlinkSync(target, link);
    at.manager.calls.length = 0;
    return { at, unit, link, target };
  }

  it("leaves a link to another unit, and names it", async () => {
    const { at, unit, link, target } = await repointed("other.service");
    writeFileSync(target, "[Service]\n");

    const off = at.watch(["off"]);

    expect(await off.done).toBe(1);
    expect(readlinkSync(link)).toBe(target);
    expect(there(unit)).toBe(false);
    expect(off.said.out).toMatch(
      /To finish by hand:\n {2}# .*default\.target\.wants\S+ leads elsewhere: look at it yourself/,
    );
    expect(off.said.out).not.toContain(`rm ${link}`);
    // Stopped, not disabled: `disable` would have taken the link.
    expect(at.manager.calls.map((c) => c[2])).not.toContain("disable");
    expect(await at.manager.service?.done).toBe(0);
  });

  it("prints no command for it where the unit file is gone", async () => {
    const { at, unit, link, target } = await repointed("other.service");
    writeFileSync(target, "[Service]\n");
    rmSync(unit);

    const off = at.watch(["off"]);

    expect(await off.done).toBe(1);
    expect(off.said.out).toContain(`# ${link} leads elsewhere`);
    expect(off.said.out).not.toContain(`rm ${link}`);
    expect(readlinkSync(link)).toBe(target);
  });

  it("names it where the unit and the record are both gone", async () => {
    const { at, unit, link, target } = await repointed("other.service");
    writeFileSync(target, "[Service]\n");
    rmSync(unit);
    rmSync(join(at.engine.home, "watch-keep.json"));

    const off = at.watch(["off"]);

    expect(await off.done).toBe(0);
    expect(off.said.out).toContain(`# ${link} leads elsewhere`);
    expect(readlinkSync(link)).toBe(target);
  });

  it("prints no command for it where --keep finds it without a record", async () => {
    const { at, unit, link, target } = await repointed("other.service");
    writeFileSync(target, "[Service]\n");
    await at.manager.service?.stop();
    rmSync(unit);
    rmSync(join(at.engine.home, "watch-keep.json"));

    const command = at.keep();

    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`# ${link} leads elsewhere`);
    expect(command.said.err).not.toContain(`rm ${link}`);
  });

  it("looks again before it removes it, after the manager was asked", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    const link = at.wants();
    const target = join(at.units, "other.service");
    writeFileSync(target, "[Service]\n");
    let go = () => {};
    at.manager.held = "is-active";
    at.manager.holds = new Promise<void>((resolve) => {
      go = resolve;
    });
    at.manager.calls.length = 0;

    const off = at.watch(["off"]);
    await vi.waitFor(() => expect(at.manager.calls.map((c) => c[2])).toContain("is-active"), WAIT);
    // `disable` took ours, and somebody puts another in its place.
    symlinkSync(target, link);
    go();

    expect(await off.done).toBe(1);
    expect(readlinkSync(link)).toBe(target);
    expect(off.said.out).toContain(`# ${link} leads elsewhere`);
  });

  it("removes a link that leads nowhere", async () => {
    const { at, link } = await repointed("gone.service");

    const off = at.watch(["off"]);

    expect(await off.done).toBe(0);
    expect(there(link)).toBe(false);
  });

  it("prints no command that would take the link, where the unit is left too", async () => {
    const { at, unit, link, target } = await repointed("other.service");
    writeFileSync(target, "[Service]\n");
    writeFileSync(unit, "# mine\n", { flag: "a" });

    const off = at.watch(["off"]);
    await off.done;

    expect(off.said.out).toContain("systemctl --user stop ");
    expect(off.said.out).not.toContain("disable");
    expect(readlinkSync(link)).toBe(target);
  });
});

posix("a refused key, while another writes or takes away", { timeout: 60_000 }, () => {
  it("is not marked in the record: what was taken away stays away", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    await at.manager.service?.stop();
    cleanup.push(await acquireLock(at.engine.home, { file: "watch-keep.lock" }));
    at.relay.reply((): Reply => ({ status: 401 }));

    const service = at.watch(["run"]);

    expect(await service.done).toBe(5);
    expect(at.kept().ended).toBeUndefined();
  });

  it("is said by the --keep that started the service, which holds that lock", async () => {
    const at = await rig();
    at.relay.reply((): Reply => ({ status: 401 }));
    // The engine answers the command only once the service has had the relay's no.
    let refusing = true;
    aroundItsQuestion(async (ask) => {
      if (refusing) await at.manager.service?.done;
      return ask();
    });

    const command = at.keep();

    expect(await command.done, command.said.out).toBe(5);
    expect(command.said.err).toContain("The relay refused this computer's key");
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);

    // What that publisher left says nothing about the next one.
    refusing = false;
    at.relay.reply((): Reply => ({ status: 204 }));
    const again = at.keep();
    expect(await again.done, again.said.err).toBe(0);
  });
});

posix("the same home by another path", { timeout: 60_000 }, () => {
  /** Kept through a link to the folder above the home. */
  async function keptThroughLink() {
    const at = await rig();
    const way = throughLink(at);
    at.manager.home = way.home;
    const command = at.watch(
      ["on", "--keep", "--relay", at.relay.url],
      { confirm: async () => true, stdoutIsTTY: true },
      way.home,
    );
    expect(await command.done, command.said.err).toBe(0);
    return { at, way };
  }

  it("is this home to `status`", async () => {
    const { at, way } = await keptThroughLink();

    const { kept } = JSON.parse(await at.status(true));

    expect(kept).toEqual({ file: at.unit(), comesBack: true, problems: [] });
    expect(await at.status()).not.toContain("moved or copied");
    expect(at.kept().home).toBe(way.home);
  });

  it("still looks at what starts it", async () => {
    const { at } = await keptThroughLink();
    rmSync(at.wants());

    const { kept } = JSON.parse(await at.status(true));

    expect(kept.comesBack).toBe(false);
    expect(kept.problems.join()).toContain("does not lead to");
  });

  it("does not call it moved where its file was changed", async () => {
    const { at } = await keptThroughLink();
    appendFileSync(at.unit(), "# changed\n");

    const off = at.watch(["off"]);

    expect(await off.done).toBe(0);
    expect(off.said.out).toContain(`${at.unit()} is left alone`);
    expect(off.said.out).not.toContain("moved or copied");
  });

  it("is this home to `off`, which takes its service away", async () => {
    const { at } = await keptThroughLink();
    const unit = at.unit();
    const link = at.wants();

    const off = at.watch(["off"]);

    expect(await off.done, off.said.out).toBe(0);
    expect(off.said.out).toContain(`removed ${unit}`);
    expect([there(unit), there(link)]).toEqual([false, false]);
    expect(at.kept()).toBeUndefined();
  });
});

posix("a refusal that comes while the engine is asked", { timeout: 60_000 }, () => {
  it("is not answered with a --keep that says it shares", async () => {
    const at = await rig();
    let first = true;
    aroundItsQuestion(async (ask) => {
      const response = await ask();
      const text = await response.text();
      if (first && (JSON.parse(text) as { sharing?: unknown }).sharing !== undefined) {
        first = false;
        // The relay says no to the next send, before the answer is back with the command.
        at.relay.reply((): Reply => ({ status: 401 }));
        await at.engine.project("lantern-shoal", "Lantern Shoal");
        await at.manager.service?.done;
      }
      return new Response(text, { status: response.status });
    });

    const command = at.keep();

    expect(await command.done, command.said.out).toBe(5);
    expect(command.said.err).toContain("The relay refused this computer's key");
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
  });
});
