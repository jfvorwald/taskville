// Windows shows the icon and the name that are inside the program file, so they are rewritten
// there. Only the build on Windows loads this.
import { readFileSync, writeFileSync } from "node:fs";

export async function brandWindows(binary: string, icon: Buffer, version: string): Promise<void> {
  const { Data, NtExecutable, NtExecutableResource, Resource } = await import("resedit");
  const program = NtExecutable.from(readFileSync(binary));
  const resources = NtExecutableResource.from(program);
  const icons = Data.IconFile.from(icon).icons.map((item) => item.data);
  for (const { id, lang } of Resource.IconGroupEntry.fromEntries(resources.entries)) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, icons);
  }
  for (const info of Resource.VersionInfo.fromEntries(resources.entries)) {
    for (const language of info.getAvailableLanguages()) {
      info.setStringValues(language, {
        ProductName: "Taskville",
        FileDescription: "Taskville",
        CompanyName: "Taskville",
        InternalName: "Taskville",
        OriginalFilename: "Taskville.exe",
      });
    }
    info.setFileVersion(version);
    info.setProductVersion(version);
    info.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(program);
  writeFileSync(binary, Buffer.from(program.generate()));
}
