import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { getSoundscape } from "../../audio/index.ts";
import { getSoundSettingsStore } from "../../audio/settings.ts";
import { SoundSection } from "../settings/SoundSection.tsx";
import { DesktopHeader } from "./DesktopHeader.tsx";

// M11.18: the header's sound button and the settings panel are one switch, seen twice.

vi.mock("../../audio/backend.ts", () => ({
  createWebAudioBackend: () => ({
    async start() {},
    setVolume() {},
    playCue() {},
    startLoop() {},
    stopLoop() {},
    silence() {},
  }),
}));
vi.mock("../../audio/loops.ts", () => ({ loadAmbientLoop: async () => new ArrayBuffer(0) }));

afterEach(() => {
  getSoundscape().disable();
  getSoundSettingsStore().set("muted", false);
});

const header = () => page.getByRole("button", { name: "Sound", exact: true });
const section = (name: string) => page.getByRole("button", { name });

describe("the two sound controls", () => {
  it("show one state at once, whichever is pressed", async () => {
    await render(
      <>
        <DesktopHeader counts={{ active: 0, needsYou: 0 }} otherProjects={[]} release={null} />
        <SoundSection />
      </>,
    );
    await expect.element(header()).toHaveAttribute("aria-pressed", "false");

    await header().click();
    await expect.element(header()).toHaveAttribute("aria-pressed", "true");
    await expect.element(section("Turn sound off")).toBeVisible();

    await section("Turn sound off").click();
    await expect.element(header()).toHaveAttribute("aria-pressed", "false");

    await section("Enable sound").click();
    await expect.element(header()).toHaveAttribute("aria-pressed", "true");

    // Muted from the header, the panel says it is off too, and turns it back on.
    await header().click();
    await expect.element(section("Enable sound")).toBeVisible();
    await section("Enable sound").click();
    await expect.element(header()).toHaveAttribute("aria-pressed", "true");
  });
});
