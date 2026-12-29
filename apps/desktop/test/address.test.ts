import { describe, expect, it } from "vitest";
import { isEngineAddress, mayRequest, outsideLink, permits } from "../src/rules/address.ts";

const origin = "http://127.0.0.1:4807";

describe("isEngineAddress: what the city's window may show", () => {
  it.each([`${origin}/`, `${origin}/v1/x?a=1#b`])("shows %s", (url) => {
    expect(isEngineAddress(url, origin)).toBe(true);
  });

  it.each([
    "http://localhost:4807/",
    "http://127.0.0.1:4808/",
    "https://127.0.0.1:4807/",
    "http://127.0.0.1:4807@example.com/",
    "https://example.com/",
    "file:///etc/passwd",
    "data:text/html,x",
    "about:blank",
    "not a url",
  ])("does not show %s", (url) => {
    expect(isEngineAddress(url, origin)).toBe(false);
  });
});

describe("mayRequest: what the city's window may fetch", () => {
  it("is the engine, and what the page makes itself", () => {
    expect(mayRequest(`${origin}/assets/a.js`, origin)).toBe(true);
    expect(mayRequest("data:image/png;base64,AA==", origin)).toBe(true);
    expect(mayRequest(`blob:${origin}/1`, origin)).toBe(true);
  });

  it("is nothing else", () => {
    expect(mayRequest("https://example.com/a.js", origin)).toBe(false);
    expect(mayRequest("http://127.0.0.1:4808/health", origin)).toBe(false);
    expect(mayRequest("ws://127.0.0.1:4807/", origin)).toBe(false);
    expect(mayRequest("file:///etc/passwd", origin)).toBe(false);
  });
});

describe("outsideLink: what goes to the system", () => {
  it.each([
    "https://github.com/jfvorwald/taskville#try-it",
    "vscode://file/home/a/b%20c.ts:12",
    "vscode-insiders://file/home/a.ts",
    "vscodium://file/home/a.ts",
    "cursor://file/home/a.ts",
    "windsurf://file/home/a.ts",
    "zed://file/home/a.ts:12",
    "vscode://file/home/my%20files/%C3%BCber/a%23b.ts:3",
    "vscode://file/home/50%25%20off.ts",
    "vscode://file/home/who%3F%3F.ts",
    "vscode://file/C:/Users/a/b.ts",
    "idea://open?file=/home/my%20files/%C3%BCber/a%23b%26c.ts&line=3",
    "subl://open?url=file:///home/my%20files/%C3%BC%23.ts",
    "idea://open?file=/home/a.ts",
    "idea://open?file=/home/a%20b.ts&line=3&column=2",
    "subl://open?url=file:///home/a.ts",
    "txmt://open?url=file:///home/a.ts&line=3",
  ])("hands over %s", (url) => {
    expect(outsideLink(url)).toBe(url);
  });

  it.each([
    "http://example.com/",
    "https://user:secret@example.com/",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,x",
    "smb://host/share",
    "ms-msdt:/id",
    "mailto:a@example.com",
    "vscode://vscode.git/clone?url=https://example.com/r",
    "cursor://anysphere.cursor-deeplink/mcp/install",
    "vscode://file",
    "vscode://file//server/share/a.ts",
    "vscode://file/%2Fserver/share/x.ts",
    "vscode://file%2F%2Fserver/share/x.ts",
    "vscode://file/%5Cserver%5Cshare",
    "vscode://file/\\\\server\\share",
    "vscode://file/%252Fserver/share/x.ts",
    "vscode://file/home/%zz.ts",
    "vscode://file/home/%C3.ts",
    "idea://open?file=/%2Fserver/share/x.ts",
    "idea://open?file=%2F%5Cserver%5Cshare",
    "idea://open?file=/%5Cserver%5Cshare",
    "idea://open?file=/%252Fserver/share",
    "idea://open?file=/home/%zz.ts",
    "subl://open?url=file:///%2Fserver/share/x.ts",
    "subl://open?url=file:///%5Cserver%5Cshare",
    "txmt://open?url=file:///%252Fserver/share",
    // Two files: an editor may open the second.
    "idea://open?file=/home/a.ts&file=//server/share/x.ts",
    "idea://open?file=//server/share/x.ts&file=/home/a.ts",
    "idea://open?file=/home/a.ts&line=3&file=/home/b.ts",
    "subl://open?url=file:///home/a.ts&url=file:////server/share",
    "subl://open?url=file:////server/share&url=file:///home/a.ts",
    "txmt://open?url=file:///home/a.ts&url=file:///home/b.ts",
    // The path of the NT object manager, which reaches shares.
    "vscode://file/%3F%3F/C:/a.ts",
    "idea://open?file=/??/C:/a.ts",
    "idea://open?file=/%3F%3F%5CUNC%5Cserver%5Cshare",
    "subl://open?url=file:///??/C:/a.ts",
    // Control characters.
    "vscode://file/tmp/a%0Ab.ts",
    "vscode://file/tmp/a%00.ts",
    "idea://open?file=/tmp/a%09b.ts",
    "idea://open?file=/tmp/a%7F.ts",
    // A line or column that is no number.
    "idea://open?file=/home/a.ts&line=x",
    "idea://open?file=/home/a.ts&line=",
    "idea://open?file=/home/a.ts&line=3&column=1%3Bx",
    "subl://open?url=file:///home/a.ts&line=-1",
    "vscode://user@file/home/a.ts",
    "vscode://file:8080/home/a.ts",
    "vscode://file/home/a.ts?windowId=_blank",
    "zed://extension/evil",
    "zed://ssh/host/path",
    "idea://com.example.plugin/run?x=1",
    "idea://open",
    "idea://open?file=relative.ts",
    "idea://open?file=//server/share/a.ts",
    "idea://open?file=/home/a.ts&run=1",
    "idea://open/more?file=/home/a.ts",
    "subl://anything",
    "subl://open?url=https://example.com/a.ts",
    "subl://open?url=file://server/share/a.ts",
    "subl://open?url=file:////server/share/a.ts",
    "subl://open?url=file:///home/a.ts&cmd=1",
    "txmt://open?url=https://example.com/",
    "not a url",
  ])("drops %s", (url) => {
    expect(outsideLink(url)).toBeUndefined();
  });
});

describe("permits", () => {
  // The app tells a person itself, without names (M13.06): a second notification from the page
  // would say the same twice.
  it("refuses notifications to the engine's page too", () => {
    expect(permits("notifications", `${origin}/`, origin, true)).toBe(false);
    expect(permits("notifications", origin, origin, true)).toBe(false);
  });

  // The page's two copy buttons. Electron asks for this one only shortly after a click.
  it("lets the engine's own page write to the clipboard, in its main frame, after a press", () => {
    const write = (requester: string, mainFrame: boolean, pressed: boolean) =>
      permits("clipboard-sanitized-write", requester, origin, mainFrame, pressed);
    expect(write(`${origin}/`, true, true)).toBe(true);
    expect(write(`${origin}/`, true, false)).toBe(false);
    expect(write(`${origin}/`, false, true)).toBe(false);
    expect(write("https://example.com/", true, true)).toBe(false);
  });

  it.each([
    "geolocation",
    "media",
    "display-capture",
    "clipboard-read",
    "midi",
    "midiSysex",
    "fullscreen",
    "pointerLock",
    "openExternal",
    "fileSystem",
    "unknown",
  ])("refuses %s", (permission) => {
    expect(permits(permission, `${origin}/`, origin, true)).toBe(false);
  });

  it("refuses notifications to any other page too", () => {
    expect(permits("notifications", "https://example.com", origin, true)).toBe(false);
    expect(permits("notifications", "", origin, true)).toBe(false);
  });
});
