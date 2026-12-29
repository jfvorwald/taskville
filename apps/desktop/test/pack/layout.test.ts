// The Electron download turned into Taskville's folder, for each system, from a download as small
// as one can be.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { layOut, setPlist } from "../../scripts/pack/layout.ts";

const root = mkdtempSync(join(tmpdir(), "tv-layout-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;

const plist = (name: string, more = "") =>
  `<?xml version="1.0"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleIdentifier</key>\n\t<string>com.github.${name}</string>\n\t<key>CFBundleName</key>\n\t<string>${name}</string>\n${more}</dict>\n</plist>\n`;

function download(files: Record<string, string>): { dist: string; folder: string } {
  const dist = join(root, `dist-${++count}`);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dist, path)), { recursive: true });
    writeFileSync(join(dist, path), text);
  }
  return { dist, folder: join(root, `out-${count}`) };
}

const linux = () =>
  download({
    electron: "program",
    "chrome-sandbox": "helper",
    "resources/default_app.asar": "electron's own app",
    LICENSE: "MIT",
    "LICENSES.chromium.html": "many",
    "locales/de.pak": "de",
  });

describe("a folder for Linux", () => {
  it("renames the program and drops the app that Electron ships", () => {
    const { dist, folder } = linux();
    const out = layOut({ platform: "linux", dist, folder, version: "1.2.3" });
    expect(readFileSync(join(folder, "taskville-bin"), "utf8")).toBe("program");
    expect(existsSync(join(folder, "electron"))).toBe(false);
    expect(existsSync(join(folder, "resources/default_app.asar"))).toBe(false);
    expect(out.binary).toBe(join(folder, "taskville-bin"));
    expect(out.app).toBe(join(folder, "resources/app"));
    expect(out.node).toBe(join(folder, "resources/node"));
    expect(out.licenses).toBe(join(folder, "licenses"));
    expect(out.from.get("taskville-bin")).toBe("electron");
    expect(out.from.get("locales/de.pak")).toBe("locales/de.pak");
    expect(out.from.has("resources/default_app.asar")).toBe(false);
  });
});

describe("a folder for Windows", () => {
  it("names the program Taskville.exe", () => {
    const { dist, folder } = download({
      "electron.exe": "program",
      "resources/default_app.asar": "app",
      LICENSE: "MIT",
    });
    const out = layOut({ platform: "win32", dist, folder, version: "1.2.3" });
    expect(out.binary).toBe(join(folder, "Taskville.exe"));
    expect(existsSync(out.binary)).toBe(true);
    expect(out.from.get("Taskville.exe")).toBe("electron.exe");
  });
});

describe.skipIf(process.platform === "win32")("an app for macOS", () => {
  const contents = "Electron.app/Contents";
  const framework = `${contents}/Frameworks/Electron Framework.framework`;
  const mac = () => {
    const made = download({
      [`${contents}/Info.plist`]: plist(
        "Electron",
        "\t<key>CFBundleExecutable</key>\n\t<string>Electron</string>\n\t<key>CFBundleDisplayName</key>\n\t<string>Electron</string>\n\t<key>CFBundleIconFile</key>\n\t<string>electron.icns</string>\n\t<key>CFBundleShortVersionString</key>\n\t<string>46.0.0</string>\n\t<key>CFBundleVersion</key>\n\t<string>46.0.0</string>\n",
      ),
      [`${contents}/MacOS/Electron`]: "program",
      [`${contents}/Resources/default_app.asar`]: "app",
      [`${contents}/Resources/electron.icns`]: "icon",
      [`${framework}/Versions/A/Electron Framework`]: "framework",
      [`${contents}/Frameworks/Electron Helper.app/Contents/Info.plist`]: plist("Electron Helper"),
      [`${contents}/Frameworks/Electron Helper.app/Contents/MacOS/Electron Helper`]: "helper",
      [`${contents}/Frameworks/Electron Helper (GPU).app/Contents/Info.plist`]:
        plist("Electron Helper (GPU)"),
      [`${contents}/Frameworks/Electron Helper (GPU).app/Contents/MacOS/Electron Helper (GPU)`]:
        "gpu",
      LICENSE: "MIT",
      "LICENSES.chromium.html": "many",
      version: "46",
    });
    symlinkSync("Versions/A/Electron Framework", join(made.dist, framework, "Electron Framework"));
    return made;
  };

  it("is Taskville in every name the system reads", () => {
    const { dist, folder } = mac();
    const out = layOut({ platform: "darwin", dist, folder, version: "1.2.3" });
    const app = join(folder, "Taskville.app/Contents");
    const main = readFileSync(join(app, "Info.plist"), "utf8");
    expect(main).not.toMatch(/Electron|46\.0\.0/);
    expect(main).toContain("<key>CFBundleIconFile</key>\n\t<string>taskville.icns</string>");
    expect(main).toContain("<string>1.2.3</string>");
    expect(readFileSync(join(app, "MacOS/Taskville"), "utf8")).toBe("program");
    for (const helper of ["Taskville Helper", "Taskville Helper (GPU)"]) {
      expect(existsSync(join(app, "Frameworks", `${helper}.app/Contents/MacOS`, helper))).toBe(
        true,
      );
      const info = readFileSync(
        join(app, "Frameworks", `${helper}.app/Contents/Info.plist`),
        "utf8",
      );
      expect(info).toContain(`<string>${helper}</string>`);
      expect(info).not.toContain("Electron");
    }
    // The framework keeps its name and its links.
    const linked = join(app, "Frameworks/Electron Framework.framework/Electron Framework");
    expect(readlinkSync(linked)).toBe("Versions/A/Electron Framework");
    expect(out.binary).toBe(
      join(app, "Frameworks/Electron Framework.framework/Versions/A/Electron Framework"),
    );
    expect(out.app).toBe(join(app, "Resources/app"));
    // Only the app is packed, so the licenses are inside it.
    expect(readFileSync(join(app, "Resources/licenses/LICENSE"), "utf8")).toBe("MIT");
    expect(existsSync(join(app, "Resources/licenses/LICENSES.chromium.html"))).toBe(true);
    expect(existsSync(join(app, "Resources/default_app.asar"))).toBe(false);
    expect(existsSync(join(app, "Resources/electron.icns"))).toBe(false);
    expect(existsSync(join(folder, "version"))).toBe(false);
    expect(out.from.get("Taskville.app/Contents/MacOS/Taskville")).toBe(
      "Electron.app/Contents/MacOS/Electron",
    );
    expect(out.from.get("Taskville.app/Contents/Resources/licenses/LICENSE")).toBe("LICENSE");
    // Rewritten files are no copies.
    expect(out.from.has("Taskville.app/Contents/Info.plist")).toBe(false);
  });
});

describe("a plist value", () => {
  it("is replaced, escaped", () => {
    expect(setPlist(plist("a"), { CFBundleName: "x < y & z" })).toContain(
      "<string>x &lt; y &amp; z</string>",
    );
  });

  it("has to be there to be replaced", () => {
    expect(() => setPlist(plist("a"), { CFBundleExecutable: "b" })).toThrow(/CFBundleExecutable/);
  });
});
