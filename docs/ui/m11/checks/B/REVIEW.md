# Design B, the city and its logbook

`docs/ui/m11/B.html` is one offline file (about 1.5 MB). It opens from disk, asks the network for
nothing, and plays the recorded minute, then holds with "Play again". Everything it says about agents comes
from `fixtures/moments`, folded in the page by the repo's own reducer.

One town stands on the left: six workplaces shaped like the thing they are for (a sawtooth workshop
with a hoist, a shelf of books, a flask, a reading glass, a padlock, a paper plane) and one home per
project on the quay in front. On the right is a column of plain sentences, newest first, with
requests pinned above it. Point at a sentence and its agent and workplace light up. A commit has no
known agent, so its project's home, sign and agents light up instead.

## Capture API

Query or hash, in any order, for example `B.html?moment=everyday&t=30&paused=1`. A hash change
applies without a reload. `html[data-ready="1"]` marks the first finished frame.

| Parameter | Values | Default |
| --- | --- | --- |
| `moment` | `everyday`, `quiet`, `busy`, `empty` | `everyday` |
| `t` | seconds, 0 to 60 | `0` |
| `paused` | `1` stops the story, the idle loops and the pulse | running |
| `night` | `1` night, `0` day | day |
| `selected` | `1` for the longest waiting request, or a tag (`11:51`), a helper's name, or an agent id | none |
| `studios` | `1` for the JAQ Studios watch view with three rigs | local view |
| `hover` | `commit`, or the number of a log line counted from the top | none |
| `panel` | `agents` or `settings` | none |
| `history` | `1` opens History at the current second | closed |
| `privacy` | `1` | off |
| `motion` | `reduce` or `full` | the system setting |
| `agents` | `0` hides the agents and their labels, for the "find the work areas" check | shown |
| `mock` | `0` hides the mockup strip at the bottom | shown |

Capture set from the brief:

- 1440x900: `?t=30&paused=1`, `?moment=quiet&t=30&paused=1`, `?moment=busy&t=30&paused=1`,
  `?t=30&paused=1&night=1`, `?t=30&paused=1&selected=1`, `?t=30&paused=1&studios=1`
- 2560x1440, 390x844 and 480x360: `?t=30&paused=1`
- No agents: `?moment=empty&paused=1`, or `?t=30&paused=1&agents=0`

From a script, `window.taskville` has `set("moment=busy&t=30&paused=1")`, `seek(seconds)`, `frame()`
(what the page is saying now), `stateAt(moment, ms)` (reducer state), `boxes()` (agent and label
boxes in CSS pixels) and `render()` (draw calls and triangles).

Keys: `N` next request, `A` agents, `L` log (then arrows and Enter), `H` History, `S` settings, `M`
sound, `Esc` back, `+` `-` `0` zoom. Drag to pan, wheel to zoom. The camera never moves by itself.
"Go to 0:30" in the mockup strip stops on the scored second.

`moment=empty` is not a recording. It is the everyday projects with no events in them.

## Beside the accepted picture, twice

Pictures: the cyberpunk quadrant of `docs/ui/01-minimal-3d-city.png` on the left, this page on the
right.

### Round 1 ([before](shots/round-1-before.jpg), [after](shots/round-1-after.jpg))

1. **Everything was equally loud.** The picture is near-neutral charcoal with light in a few places.
   Mine spread saturated blue-violet over every wall. Fix: darker, greyer walls and roofs, far fewer
   lit panes, a stronger sun and a weaker fill.
2. **The agent who needed me was hidden.** The picture leaves people clear on open ground. Mine had
   the 11:52 session behind Dispatch and its paper plane. Fix: Dispatch moved to the front corner and
   a low park took its place.
3. **Text lay on the buildings.** The picture sets names in the empty dark. Mine put plates over
   roofs and faces. Fix: buildings now cost something when a label is placed, so labels go to open
   ground or beside the town when there is room.

### Round 2 (before is the round 1 after picture, [after](shots/round-2-after.jpg))

1. **The ground was murk.** The picture's streets are a readable slab with kerbs, paving and pale
   crossings. Mine were near-black purple, so buildings seemed to float. Fix: lighter slate ground,
   brighter kerbs and crossings, paving seams, wider pools of lamp light.
2. **The heart of the town was covered.** The picture's glowing block lights the middle. Mine was
   under a coral label. Fix: a brighter pool with light on the paving, and labels now avoid it.
3. **Agents sank into what was behind them.** The picture's pale figures are crisp. My mint agent
   measured 1.3:1 at its edge in front of the lit Test Lab door. Fix: every agent has a thin dark
   outline, which turns white and thicker when pointed at. Edges now measure 3.6:1 or better.

Still behind the picture: it is calmer, because it shows four agents and four short labels. This page
shows six to twelve with real names and files, so there is more text over the town, and in the busy
minute some labels still cover roofs. The picture's walls also have a fine rendered texture that
these procedural materials do not match.

## What each skill changed

- **jaq-design** (wins after the owner's prompt): 44 px targets, checked text contrast, few words per
  screen, no decoration that means nothing. It is why the small window drops everything except the
  town, one request and its buttons.
- **frontend-design**: asked for one idea carried all the way. That became the logbook voice: a serif
  for sentences, a plain sans for signs and controls, a mono only for exact commands.
- **unslop**: removed glow halos on panels, uppercase labels, badges and gradient text, and led to
  marks drawn for each project instead of colored dots.
- **threejs-game-director**: set the order of work: a testable story first, then one finished view,
  then the other sizes.
- **threejs-aaa-graphics-builder**: distinct outlines for each workplace, contact shade, one sun and
  one fill, tone mapping, and a scorecard habit of judging from captures. Its post-processing advice
  was not used, because the owner's prompt rules it out.
- **threejs-game-ui-designer**: labels anchored to agents with leads, a priority order (a request is
  placed first and nothing covers it), and separate layouts for phone and small window.

## Decisions to know about

- Sessions share a username, so each is called by its start time, like a train: "The 11:52
  Brindlefin". Two in one minute get seconds. The tag never changes.
- Whoever needs you turns coral and raises a hand. There is no speech bubble, so no agent text or
  joke can be bigger than the request. The project mark stays on the chest and in the label.
- The log leaves out a tool call while its own request is still open, so nothing reads as running
  when it is waiting.
- Walking is presentation. The pin says where a walk stopped and says "possibly" where the recording
  is a guess.
- Times are the fixture's UTC. Day is the default light so captures match. "Follow the clock" is in
  settings.
- The small window has Agents, and settings behind it, but no History.
- In the small window, "1 of 2" shows the next request and brings its agent into view if it is outside
  the picture. That is the only place where a button moves the camera.
- The other three themes are listed in settings but cannot be chosen.
- The watch view is built only from the fixture's field-limited snapshots and offers no answers. This
  single mockup file also carries the local recording for the other views. A real watch page must
  never receive it.

## Checks

Quick local checks only:

- `node --test docs/ui/m11/checks/B/test/story.test.mjs`: 13 pass. The tests were written before the
  code. They cover reducer parity, the scored second, wording, walks, privacy and the watch fields.
- `node docs/ui/m11/checks/B/ui.check.mjs`: 34 pass, headless Chromium on this Mac's GPU, offline.
  Labels never overlap or cover a requester at any sampled moment of the everyday minute (each
  second) and the busy minute (each half second). Text is 14 px or more and at least 4.8:1 in 19
  page states. Agents are 67 px tall at 1440x900 and 48 px in the small window, helpers 44 and 32 px.
- Median edge contrast per agent at 0:30: 4.7:1 to 9.7:1 by day, 3.6:1 to 7.1:1 at night. That is the
  strongest step across the ground, outline and body. It is not true at every pixel of an edge:
  between 64% and 100% of samples reach 3:1, lowest where two agents stand close together.
- Lead note. The original browser check included two timing probes on this Mac. This conflicted with
  the request to keep benchmarks off the Mac. Their numbers are excluded from the comparison.
  The two probes are now opt-in on other systems only. The remaining 32 checks are functional.
- The blurred busy picture was looked at: the three coral agents and labels are the first things seen.
- Biome passes on these files.

On the phone, agents are about 30 px tall, because the whole town stays in view. Labels and pins carry
the names there.

NOT RUN: `pnpm check`, the full suite, other browsers, a real phone, a screen reader, long-run memory
or battery, and any scoring by a fresh reader.

## Files

- `src/`: `story.js`, `watch.js`, `motion.js`, `layout.js`, `tags.js` and `words.js` are plain logic.
  `city.js`, `buildings.js`, `people.js` and `kit.js` draw. `main.js` is the page.
- `node docs/ui/m11/checks/B/build.mjs` rebuilds the page. three.js, zod and the fonts (Barlow,
  Newsreader, IBM Plex Mono) are inlined, with their licenses in the file.
- `node docs/ui/m11/checks/B/shoot.mjs <folder> "name=1440x900?t=30&paused=1"` saves a picture.
- `src/fonts/LICENSE-newsreader.txt` joins the copyright line found in the font file with the
  standard Open Font License text, because the font came without its own license file.
