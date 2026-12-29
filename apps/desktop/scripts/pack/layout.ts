// The Electron download turned into Taskville's folder: its files copied under our names, without
// the app Electron ships. What of ours goes in afterwards is the build's.
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { listing } from "./listing.ts";

export interface LayOut {
  platform: NodeJS.Platform;
  /** The unpacked Electron download. */
  dist: string;
  folder: string;
  version: string;
}

export interface Folder {
  /** The file with the fuse wire. */
  binary: string;
  /** Where our app goes, where the Node for the hooks goes, and where the licenses go. */
  app: string;
  node: string;
  licenses: string;
  /** Each file copied as it was, by its path here: its path in the download. */
  from: Map<string, string>;
}

const escaped = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Replaces the strings of these keys of a property list in XML. */
export function setPlist(xml: string, values: Record<string, string>): string {
  return Object.entries(values).reduce((text, [key, value]) => {
    const pair = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`);
    if (!pair.test(text)) throw new Error(`The property list has no string ${key}`);
    return text.replace(pair, (_all, head: string, tail: string) => head + escaped(value) + tail);
  }, xml);
}

const BUNDLE_ID = "local.taskville.desktop";

export function layOut({ platform, dist, folder, version }: LayOut): Folder {
  /** The download's path of every file copied, by its path in the folder. */
  const from = new Map<string, string>();
  for (const { path, sha256 } of listing(dist)) if (sha256 !== undefined) from.set(path, path);
  mkdirSync(folder, { recursive: true });
  cpSync(dist, folder, { recursive: true, verbatimSymlinks: true });

  const move = (old: string, next: string) => {
    renameSync(join(folder, old), join(folder, next));
    for (const [path, source] of [...from]) {
      if (path !== old && !path.startsWith(`${old}/`)) continue;
      from.delete(path);
      from.set(next + path.slice(old.length), source);
    }
  };
  const drop = (path: string) => {
    rmSync(join(folder, path), { recursive: true, force: true });
    from.delete(path);
  };
  const rewrite = (path: string, change: (text: string) => string) => {
    writeFileSync(join(folder, path), change(readFileSync(join(folder, path), "utf8")));
    from.delete(path);
  };

  if (platform === "darwin") {
    const contents = "Taskville.app/Contents";
    move("Electron.app", "Taskville.app");
    move(`${contents}/MacOS/Electron`, `${contents}/MacOS/Taskville`);
    // Electron looks for its helpers by the app's name.
    for (const helper of readdirSync(join(folder, contents, "Frameworks"))) {
      const kind = /^Electron (Helper.*)\.app$/.exec(helper)?.[1];
      if (kind === undefined) continue;
      const name = `Taskville ${kind}`;
      const at = `${contents}/Frameworks/${name}.app`;
      move(`${contents}/Frameworks/${helper}`, at);
      move(`${at}/Contents/MacOS/Electron ${kind}`, `${at}/Contents/MacOS/${name}`);
      rewrite(`${at}/Contents/Info.plist`, (xml) =>
        setPlist(xml, {
          CFBundleName: name,
          CFBundleIdentifier: `${BUNDLE_ID}.helper`,
        }),
      );
    }
    rewrite(`${contents}/Info.plist`, (xml) =>
      setPlist(xml, {
        CFBundleName: "Taskville",
        CFBundleDisplayName: "Taskville",
        CFBundleExecutable: "Taskville",
        CFBundleIdentifier: BUNDLE_ID,
        CFBundleIconFile: "taskville.icns",
        CFBundleShortVersionString: version,
        CFBundleVersion: version,
      }),
    );
    drop(`${contents}/Resources/default_app.asar`);
    drop(`${contents}/Resources/electron.icns`);
    drop("version");
    const licenses = `${contents}/Resources/licenses`;
    mkdirSync(join(folder, licenses));
    for (const name of ["LICENSE", "LICENSES.chromium.html"]) {
      if (from.has(name)) move(name, `${licenses}/${name}`);
    }
    return {
      binary: join(
        folder,
        contents,
        "Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
      ),
      app: join(folder, contents, "Resources/app"),
      node: join(folder, contents, "Resources/node"),
      licenses: join(folder, licenses),
      from,
    };
  }

  // On Linux the program is started by a script of the name, which the build writes.
  const [old, next] =
    platform === "win32" ? ["electron.exe", "Taskville.exe"] : ["electron", "taskville-bin"];
  move(old as string, next as string);
  drop("resources/default_app.asar");
  return {
    binary: join(folder, next as string),
    app: join(folder, "resources/app"),
    node: join(folder, "resources/node"),
    licenses: join(folder, "licenses"),
    from,
  };
}
