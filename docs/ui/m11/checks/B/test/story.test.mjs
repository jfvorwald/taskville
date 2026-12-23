import assert from "node:assert/strict";
import { test } from "node:test";
import { loadMoment, watchEverydayAt } from "../../../../../../fixtures/moments/index.ts";
import { collect } from "../src/data.mjs";
import { footprints } from "../src/layout.js";
import { createStory, plain } from "../src/story.js";
import { createWatchStory } from "../src/watch.js";

const data = JSON.parse(JSON.stringify(collect()));
const story = (name) => createStory(data.moments[name]);
const watch = () => createWatchStory(data.watch);
const by = (frame, tag) => frame.agents.find((a) => a.tag === tag && !a.helper);
const lines = (frame) => frame.log.map((entry) => plain(entry.say));

test("the page folds the recorded events with the repo's reducer to the fixture's own state", () => {
  for (const name of ["quiet", "everyday", "busy"]) {
    const moment = loadMoment(name);
    const page = story(name);
    for (const at of [0, 2000, 19000, 24000, 29500, 30000, 42000, 60000]) {
      assert.deepEqual(page.statesAt(at), JSON.parse(JSON.stringify(moment.stateAt(at))));
    }
  }
});

test("the opening frames hold 1, 6 and 12 agents", () => {
  assert.equal(story("quiet").at(0).agents.length, 1);
  assert.equal(story("everyday").at(0).agents.length, 6);
  assert.equal(story("busy").at(0).agents.length, 12);
});

test("the scored second answers who needs me, for what, and what I can do", () => {
  const frame = story("everyday").at(30000);
  assert.deepEqual(
    frame.needs.map((n) => [plain(n.say), n.command, n.waited, n.actions]),
    [
      [
        "The 11:52 Brindlefin wants to run",
        "pnpm test -- canopy",
        "6 s",
        ["allow", "deny", "open"],
      ],
      [
        "The 11:54 Brindlefin needs permission. What for was not recorded.",
        undefined,
        "4 s",
        ["open"],
      ],
    ],
  );
  assert.equal(frame.needs[0].projectId, "kite-fen");
  assert.equal(frame.needs[1].projectId, "lantern-shoal");
  assert.equal(frame.counts.needs, 2);
  assert.equal(frame.counts.working, 4);
});

test("the scored second says who is doing what, in plain words", () => {
  const frame = story("everyday").at(30000);
  assert.equal(plain(by(frame, "11:53").doing), "Editing canopy-layer.ts");
  assert.equal(plain(by(frame, "11:55").doing), "Writing windward-palette.ts");
  assert.equal(plain(by(frame, "11:51").doing), "Possibly running tests");
  assert.equal(plain(frame.agents.find((a) => a.helper).doing), "Reading ridge-notes.md");
  assert.equal(plain(by(frame, "11:52").doing), "Wants to run pnpm test -- canopy");
  assert.equal(plain(by(frame, "11:54").doing), "Needs permission, reason unknown");
});

test("the logbook reads newest first and names no author for a commit", () => {
  const frame = story("everyday").at(30000);
  assert.deepEqual(lines(frame).slice(0, 6), [
    "Kite Fen has a new commit, “Add windward color samples”. Git doesn't say which agent made it.",
    "The 11:55 Brindlefin is writing windward-palette.ts in the Workshop.",
    "The 11:53 Brindlefin is editing canopy-layer.ts in the Workshop.",
    "The 11:52 Brindlefin read canopy-index.md in the Archives.",
    "The 11:51 Brindlefin is possibly running tests at the Test Lab, with pnpm test -- tidepool.",
    "index-scout, helping the 11:52 Brindlefin, is reading ridge-notes.md in the Archives.",
  ]);
  assert.equal(frame.log[0].projectId, "kite-fen");
  assert.equal(frame.log[0].agentId, undefined);
  assert.equal(frame.log[1].place, "workshop");
});

test("results are never claimed without a record", () => {
  const late = story("everyday").at(60000);
  const text = lines(late).join("\n");
  assert.match(text, /possible test run came back\. The result was not recorded\./);
  assert.match(text, /The 11:53 Brindlefin's turn failed: “overloaded: The turn ended early\.”/);
  assert.match(text, /index-scout came back to the 11:52 Brindlefin: “Indexed the ridge notes\.”/);
  assert.match(text, /The 11:55 Brindlefin wrote windward-palette\.ts and 1 other file/);
  assert.doesNotMatch(text, /passed|almost|successfully/i);
  const busy = lines(story("busy").at(60000)).join("\n");
  assert.match(busy, /review-scout came back to the 11:56:49 Brindlefin\. It left no summary\./);
});

test("unknowns stay visible", () => {
  const frame = story("everyday").at(0);
  assert.equal(plain(by(frame, "11:51").doing), "Nothing recorded yet");
  assert.equal(by(frame, "11:51").place, "home");
});

test("two agents in one minute still get different tags", () => {
  const seen = story("busy")
    .at(30000)
    .agents.map((a) => `${a.name} ${a.tag}`);
  assert.equal(new Set(seen).size, seen.length);
});

test("the walk: leaves Dispatch, works at the Archives, is stopped short of the Test Lab", () => {
  const s = story("everyday");
  const id = by(s.at(0), "11:52").id;
  const at = (ms) => s.motion.at(id, ms);
  assert.equal(at(500).walking, false);
  assert.equal(at(500).to, "dispatch");
  assert.equal(at(2000).walking, true);
  assert.equal(at(2000).to, "archives");
  assert.equal(
    plain(by(s.at(2000), "11:52").doing),
    "Going to the Archives to read canopy-index.md",
  );
  assert.equal(at(19000).walking, false);
  assert.equal(plain(by(s.at(19000), "11:52").doing), "Reading canopy-index.md");
  assert.equal(
    plain(by(s.at(22500), "11:52").doing),
    "Going to the Test Lab, possibly to run tests",
  );
  assert.equal(at(29500).walking, false);
  assert.equal(at(29500).stopped, true);
  assert.equal(at(29500).to, "test_lab");
  assert.deepEqual([at(29500).x, at(29500).z], [at(24000).x, at(24000).z]);
});

test("nobody walks through a wall or stands on somebody else", () => {
  for (const name of ["quiet", "everyday", "busy"]) {
    const s = story(name);
    for (let ms = 0; ms <= 60000; ms += 250) {
      const spots = s.at(ms).agents.map((a) => s.motion.at(a.id, ms));
      for (const [i, p] of spots.entries()) {
        for (const [x0, z0, x1, z1] of footprints()) {
          assert.ok(!(p.x > x0 && p.x < x1 && p.z > z0 && p.z < z1), `${name} ${ms} in a wall`);
        }
        for (const q of spots.slice(i + 1)) {
          if (p.walking || q.walking || p.to === "parent" || q.to === "parent") continue;
          assert.ok(Math.hypot(p.x - q.x, p.z - q.z) > 0.5, `${name} ${ms} overlap`);
        }
      }
    }
  }
});

test("a long wait becomes a break, and a request ends it", () => {
  const quiet = story("quiet").at(0);
  assert.equal(plain(quiet.agents[0].doing), "On a break, waiting for your next message");
  assert.equal(quiet.agents[0].place, "break");
  assert.equal(quiet.counts.needs, 0);
  const busy = story("busy").at(30000);
  assert.equal(busy.counts.needs, 3);
});

test("privacy mode leaves no file, command or quoted words", () => {
  const s = story("busy");
  for (let ms = 0; ms <= 60000; ms += 5000) {
    const frame = s.at(ms, { privacy: true });
    const text = [
      ...lines(frame),
      ...frame.agents.map((a) => plain(a.doing)),
      ...frame.needs.map((n) => plain(n.say)),
    ].join("\n");
    assert.doesNotMatch(text, /\.(ts|md)|pnpm|“|spools|braid/);
    assert.ok(frame.needs.every((n) => n.command === undefined && !n.actions.includes("allow")));
  }
});

test("the watch view carries the safe fields and nothing else", () => {
  assert.deepEqual(data.watch.snapshots.find((s) => s.atMs === 29000).rigs.length, 3);
  assert.deepEqual(
    data.watch.snapshots.filter((s) => s.atMs <= 30000).at(-1).rigs[0].projects,
    JSON.parse(JSON.stringify(watchEverydayAt(30000)))[0].projects,
  );
  const s = watch();
  for (let ms = 0; ms <= 60000; ms += 1000) {
    const frame = s.at(ms);
    const text = JSON.stringify(frame);
    assert.doesNotMatch(
      text,
      /\.ts|\.md|pnpm|canopy|commit|possibly|Test Lab|test_lab|\/synthetic/i,
    );
    assert.ok(frame.needs.every((n) => n.actions.length === 0));
  }
  const frame = s.at(30000);
  assert.deepEqual(
    frame.rigs.map((r) => [r.name, r.status]),
    [
      ["Paper Tern", "online"],
      ["Spool Heron", "online"],
      ["Copper Snipe", "offline"],
    ],
  );
  assert.equal(frame.agents.length, 7);
  assert.equal(plain(by(frame, "11:53").doing), "Implementing");
  assert.equal(plain(by(frame, "11:51").doing), "Unknown");
  assert.equal(plain(frame.needs[0].say), "The 11:52 Brindlefin needs you");
});
