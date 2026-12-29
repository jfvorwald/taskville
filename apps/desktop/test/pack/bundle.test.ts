// The two things a bundle of the app needs that a checkout does not, and the order it starts in.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { desktopSource, nodeForHooks, pageFiles } from "../../scripts/pack/bundle.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const source = (path: string) => readFileSync(`${root}${path}`, "utf8");

describe("the app's own modules in a bundle", () => {
  it("run the command line that is packed beside them", () => {
    const out = desktopSource(
      "apps/desktop/src/shell/own-engine.ts",
      source("apps/desktop/src/shell/own-engine.ts"),
    );
    expect(out).toContain('new URL("../../../../engine/bin/taskville.js", import.meta.url)');
    expect(out).not.toContain("cli/src/main.ts");
  });

  it("keep the paths that stay true", () => {
    const page = source("apps/desktop/src/shell/page.ts");
    expect(desktopSource("apps/desktop/src/shell/page.ts", page)).toBe(page);
  });

  it("fail the build for another way of finding a file", () => {
    expect(() => desktopSource("x.ts", 'new URL("../../x", import.meta.url)')).toThrow(/x\.ts/);
    expect(() => desktopSource("x.ts", "import.meta.dirname")).toThrow(/x\.ts/);
  });
});

describe("the Node the installed hooks run under", () => {
  const rule = () => {
    const plugin = nodeForHooks("linux");
    return { plugin, run: (id: string, code: string) => plugin.transform(code, id)?.code ?? code };
  };

  it("is the one in the build, not the program the installer runs in", () => {
    const { run } = rule();
    const out = run("/r/apps/cli/src/commands/install.ts", "realpathSync(process.execPath)");
    expect(out).toBe(
      'realpathSync(process.getBuiltinModule("node:url").fileURLToPath(new URL("../../../node/bin/node", import.meta.url)))',
    );
    expect(
      nodeForHooks("win32").transform("process.execPath", "C:\\r\\apps\\cli\\src\\a.ts")?.code,
    ).toContain('"../../../node/node.exe"');
    expect(run("/r/apps/engine/src/a.ts", "process.execPath")).toBe("process.execPath");
  });

  it("has to have reached every place that writes it into a hook, Windows' own among them", () => {
    const { plugin, run } = rule();
    run("/r/apps/cli/src/commands/install.ts", "process.execPath");
    expect(() => plugin.check()).toThrow(/install-settings\.ts/);
    run("/r/apps/cli/src/commands/install-settings.ts", "process.execPath");
    expect(() => plugin.check()).toThrow(/install-windows\.ts/);
    run("/r/apps/cli/src/commands/install-windows.ts", "realpathSync.native(process.execPath)");
    expect(() => plugin.check()).not.toThrow();
  });

  it("finds them as the sources are", () => {
    for (const file of ["install.ts", "install-settings.ts", "install-windows.ts"]) {
      expect(source(`apps/cli/src/commands/${file}`)).toContain("process.execPath");
    }
  });
});

describe("the app's own page", () => {
  it("is packed with every file it names", () => {
    const files = pageFiles(root);
    expect(files).toContain("apps/desktop/src/shell/page/index.html");
    expect(files).toContain("apps/desktop/src/shell/page/preload.js");
    expect(files).toContain("apps/web/src/styles/tokens.css");
    expect(files.filter((file) => file.includes("test"))).toEqual([]);
  });
});

describe("the packaged app's start", () => {
  it("runs the guard before the app", () => {
    const entry = source("apps/desktop/packaged/entry.js");
    const guard = entry.indexOf('import "./guard.js"');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(entry.indexOf("shell/main.js"));
  });
});
