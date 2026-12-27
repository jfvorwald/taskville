/**
 * How a recorded path is shown. A path is recorded text: its folders, name and extension all say
 * something, so under privacy none of it is shown, only that there is a file (M11.19).
 */
export function displayPath(path: string, { privacy }: { privacy: boolean }): string {
  return privacy ? "a file" : path;
}
