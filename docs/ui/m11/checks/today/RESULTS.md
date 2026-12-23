# Stage 0 baseline on Ubuntu under WSL2

Tested lead commit `ebbbfd83dcb608dc16bd580662e98e4dc558fee6` with the same app source as `2b612f9f2b64f4531c0acfd218c54632c4a9b4d5`.

- `pnpm install --frozen-lockfile` succeeded. A single `pnpm check` passed typecheck, lint and 6,075 tests across 411 files. Biome reported 13 warnings and 3 informational findings on the lead checkout.
- The targeted fixture test passed 4 of 4 cases and the full adapters package passed 1,060 of 1,060. The capture suite's playback plan test first failed on the missing replay module, then passed with separate mapped events and a raw bridge beat.
- The standard web build succeeded. Vite reported several output chunks above 500 kB after minification.
- All ten scene replays passed. Chromium decoded all 13 PNGs at their requested sizes, including the native 1440×900 Everyday blur made with a 14 px Gaussian filter. An independent pixel check confirmed 13 distinct decoded images.
- Environment was Ubuntu 24.04.4 LTS on x86-64 WSL2, kernel `6.6.87.2-microsoft-standard-WSL2`, AMD Ryzen 7 9800X3D, Node 26.15.1, pnpm 12.4.2, Playwright 1.64.1 and headless Chromium 156.0.8078.4 (Playwright build 1248). Chromium used ANGLE Vulkan SwiftShader (Subzero), DPR 1 and a UTC browser timezone. The shell used a process-local `umask 022` and the workspace-local Ubuntu jq 1.7.1 package (binary banner `jq-1.7`).

## Joined state

The clock ran each populated fixture through 00:60. Events after the cut stayed out of each frame. The replay checked the ordered engine log for both projects through each checkpoint and through the end. At 00:30 Everyday shows four Kite Fen agents in the list and two global requests, with Lantern Shoal reduced to its header chip. The two Workshop agents have identical Brindlefin / Implementing labels. Their different files and the 00:29 Git commit are absent from the unselected frame.

The raw Bash request arrived at 00:24 and stayed held through the score and the end of playback. The selected card showed the exact `pnpm test -- canopy` command in the raw input JSON, the synthetic working directory and enabled Allow once, Deny and Open session. Its visible elapsed-time text read 5s at the 00:30 cut. No browser command POST, engine command event or answer occurred. The synthetic caller disconnected during teardown.

## Visual inspection

- The empty city has recognizable building shapes and no work-area labels. The walk labels use generic activity and “on the way.” They omit the file and destination, and the inferred test activity appears simply as “Testing.”
- In Everyday, the visible agents are about 23 px tall at 1440×900. The bright windows and lamps dominate the night frame, where the agents are hard to pick out against the ground. By day the saturated break area competes with the pending request.
- In the blurred frame, the purple break area and cyan city features stand out more than the waiting agent.
- At 390×844, both project chips are clipped on the left, Reset view is clipped on the right, and History is outside the captured viewport. The phone and compact frames are desktop Chromium viewport tests.
- At 480×360, the counts cover part of the pairing badge, the camera toolbar's background covers the Workshop labels, and the agent list takes up much of the lower-left city.

## Busy DOM measurements

The scene shows six of the 12 agents in the Kite Fen city and list, and three requests in the global counter. The probe sampled 240 times at about 250 ms intervals through the minute.

| Intersection | Observed range | Samples | Largest area |
| --- | --- | ---: | ---: |
| Pending-request quip over a name tag | 00:24.133 to 00:27.881 | 16 | 3,047 px² |
| Other quip over a name tag | 00:51.631 to 00:55.381 | 16 | 2,765 px² |

Zero sampled intersections between two name tags and zero viewport-clipped boxes in the sampled Busy elements. Tags can still be displaced from the agents without a connector, and DOM rectangles cannot establish whether an overlay covers a body on the WebGL canvas.

Computed sizes were 12 px for world names and activities, 11 px for “on the way” and break notes, 13 px for quip text, and 11 px for its factual subline. Header, camera and Settings controls were 14 px, and History was 13.33 px. World names and activities were also 12 px at 2560×1440.

## Walking timing

| Beat | Visible label update | Time from POST dispatch |
| --- | --- | ---: |
| Read starts at 00:01 | Researching / on the way | 19 ms |
| Bash starts at 00:21 | Testing / on the way | 15 ms |
| Bridge raises the request at 00:24 | Needs you, with the presentation still walking | 27 ms |

Aligned monotonic clocks gave an estimated ±3 ms timing uncertainty. The POST-to-DOM interval includes engine processing and transport, so it gives an upper bound on browser receipt to visible DOM update in this run. The movement stopped at the safe point around 00:29.435. Screenshot dispatches for the 00:02, 00:19 and 00:29.500 frames were at 00:02.012, 00:19.010 and 00:29.509. The engine log held at each cutoff while the screenshot encoded. Physical display latency and GPU performance were outside these measurements.
