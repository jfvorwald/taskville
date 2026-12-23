// node docs/ui/m11/checks/B/ui.check.mjs [name part]
// Opens the built file offline in Chromium and measures what the brief asks for. Quick on purpose:
// one browser, no recording, no server.
import assert from "node:assert/strict";
import { page as file, launch } from "./shoot.mjs";

const only = process.argv[2];
const browser = await launch();
const results = [];
const note = (text) => console.log(`       ${text}`);

async function open(query, width = 1440, height = 900, options = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    offline: true,
    ...options,
  });
  const tab = await context.newPage();
  const problems = [];
  const asked = [];
  tab.on("pageerror", (e) => problems.push(e.message));
  tab.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  tab.on(
    "request",
    (r) => !r.url().startsWith("data:") && !r.url().startsWith("blob:") && asked.push(r.url()),
  );
  await tab.goto(`${file}?${query}`);
  await tab.waitForSelector("html[data-ready]");
  return Object.assign(tab, { problems, asked, done: () => context.close() });
}
async function check(name, run) {
  if (only && !name.includes(only)) return;
  try {
    await run();
    results.push(true);
    console.log(`ok     ${name}`);
  } catch (error) {
    results.push(false);
    console.log(
      `NOT OK ${name}\n       ${String(error.message).split("\n").slice(0, 6).join("\n       ")}`,
    );
  }
}
const over = (a, b) =>
  Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 &&
  Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;

/** Text smaller than 14 px, text under 4.5:1 on its own plate, and boxes cut by the window. */
const audit = () => {
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgba = (css) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const mix = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
  const lum = (c) => {
    const [r, g, b] = c.map((v) =>
      v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const small = [];
  const faint = [];
  const cut = [];
  const seen = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let least = 99;
  while (seen.nextNode()) {
    const text = seen.currentNode.textContent.trim();
    const el = seen.currentNode.parentElement;
    if (text === "" || el.closest("script, style, .unseen, [hidden], :disabled")) continue;
    const range = document.createRange();
    range.selectNodeContents(seen.currentNode);
    const r = range.getBoundingClientRect();
    if (r.width === 0 || !el.checkVisibility()) continue;
    const style = getComputedStyle(el);
    if (parseFloat(style.fontSize) < 13.99) small.push(`${text} ${style.fontSize}`);
    let under = rgba(getComputedStyle(document.documentElement).getPropertyValue("--void"));
    const stack = [];
    for (let e = el; e; e = e.parentElement)
      stack.unshift(rgba(getComputedStyle(e).backgroundColor));
    for (const layer of stack) under = [...mix(layer, under), 1];
    const ink = mix(rgba(style.color), under);
    const [a, b] = [lum(ink), lum(under.slice(0, 3))].sort((x, y) => y - x);
    const ratio = (a + 0.05) / (b + 0.05);
    least = Math.min(least, ratio);
    if (ratio < 4.5) faint.push(`${text} ${ratio.toFixed(2)}`);
    const scroller = el.closest("#log, #leaf, #book, pre");
    if (
      !scroller &&
      (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5)
    )
      cut.push(text);
    const clip = el.closest(".doing");
    if (clip && clip.scrollWidth > clip.clientWidth + 1) cut.push(`${text} (shortened)`);
  }
  const targets = [...document.querySelectorAll("button")]
    .filter((b) => b.checkVisibility() && !b.disabled && !b.closest("#labels, dd"))
    .map((b) => {
      const r = b.getBoundingClientRect();
      const more = getComputedStyle(b, "::after");
      const grow = more.content === "none" ? 0 : -parseFloat(more.top) - parseFloat(more.bottom);
      return [b.textContent.trim(), Math.round(r.width), Math.round(r.height + grow)];
    })
    .filter(([, w, h]) => w < 43.5 || h < 43.5);
  return { small, faint, cut, targets, least };
};

/** What a person or a screen reader can meet, without parts that are hidden. */
const shownText = () =>
  [...document.querySelectorAll("#town, #book")]
    .map((part) => {
      const copy = part.cloneNode(true);
      for (const el of copy.querySelectorAll("[hidden]")) el.remove();
      const spoken = [...copy.querySelectorAll("[aria-label]")].map((el) => el.ariaLabel);
      return [copy.textContent, ...spoken].join(" ");
    })
    .join(" ");

await check("opens from disk, asks the network for nothing, throws nothing", async () => {
  for (const q of ["", "moment=empty", "moment=quiet", "moment=busy", "studios=1"]) {
    const tab = await open(q);
    await tab.waitForTimeout(400);
    assert.deepEqual(tab.problems, []);
    assert.equal(tab.asked.length, 1, tab.asked.join());
    await tab.done();
  }
});

await check("runs by itself, and Go to 0:30 stops on the scored second", async () => {
  const tab = await open("");
  const a = await tab.evaluate(() => window.taskville.frame().t);
  await tab.waitForTimeout(700);
  const b = await tab.evaluate(() => window.taskville.frame().t);
  assert.ok(b > a + 300, `${a} -> ${b}`);
  await tab.click('[data-mock="seek"]');
  await tab.waitForTimeout(150);
  assert.equal(await tab.evaluate(() => window.taskville.frame().t), 30000);
  await tab.done();
});

for (const [moment, step] of [
  ["everyday", 1000],
  ["busy", 500],
]) {
  await check(
    `${moment}: labels never overlap or cover someone who needs you, all minute`,
    async () => {
      const tab = await open(`moment=${moment}&t=0&paused=1`);
      const frames = await tab.evaluate((stepMs) => {
        const out = [];
        for (let ms = 0; ms <= 60000; ms += stepMs) {
          window.taskville.seek(ms / 1000);
          out.push({ ms, boxes: window.taskville.boxes() });
        }
        return out;
      }, step);
      const bad = [];
      for (const { ms, boxes } of frames) {
        const shown = boxes.filter((b) => b.label);
        for (const [i, a] of shown.entries()) {
          for (const b of shown.slice(i + 1))
            if (over(a.label, b.label)) bad.push(`${ms}: ${a.id} on ${b.id}`);
          for (const b of boxes)
            if (b.mood === "needs" && over(a.label, b.body))
              bad.push(`${ms}: ${a.id} covers ${b.id}`);
        }
      }
      note(
        `${frames.length} moments, up to ${Math.max(...frames.map((f) => f.boxes.length))} agents`,
      );
      assert.deepEqual(bad, []);
      await tab.done();
    },
  );
}

await check(
  "agents about 70 px tall at 1440x900, helpers at least 32, small window at least 48",
  async () => {
    for (const [w, h, least, helper] of [
      [1440, 900, 60, 32],
      [480, 360, 48, 31],
    ]) {
      const tab = await open("moment=busy&t=30&paused=1", w, h);
      // body.h carries a margin for the label rules; the figure itself is 1.08 units at 33 degrees.
      const sizes = await tab.evaluate(() =>
        window.taskville.boxes().map((b) => ({ helper: b.helper, h: b.figure })),
      );
      const own = sizes.filter((s) => !s.helper).map((s) => s.h);
      const helpers = sizes.filter((s) => s.helper).map((s) => s.h);
      note(
        `${w}x${h}: agents ${Math.min(...own).toFixed(0)} px, helpers ${Math.min(...helpers).toFixed(0)} px`,
      );
      assert.ok(Math.min(...own) >= least && Math.min(...helpers) >= helper);
      await tab.done();
    }
  },
);

const PAGES = [
  ["everyday", "t=30&paused=1", 1440, 900],
  ["busy", "moment=busy&t=30&paused=1", 1440, 900],
  ["quiet", "moment=quiet&t=30&paused=1", 1440, 900],
  ["empty", "moment=empty&paused=1", 1440, 900],
  ["night", "t=30&paused=1&night=1", 1440, 900],
  ["selected", "t=30&paused=1&selected=1", 1440, 900],
  ["agents", "t=30&paused=1&panel=agents", 1440, 900],
  ["settings", "t=30&paused=1&panel=settings", 1440, 900],
  ["history", "t=30&paused=1&history=1", 1440, 900],
  ["studios", "t=30&paused=1&studios=1", 1440, 900],
  ["wide", "t=30&paused=1", 2560, 1440],
  ["phone", "t=30&paused=1", 390, 844],
  ["phone selected", "t=30&paused=1&selected=1", 390, 844],
  ["phone studios", "t=30&paused=1&studios=1", 390, 844],
  ["compact", "t=30&paused=1", 480, 360],
  ["compact busy", "moment=busy&t=30&paused=1", 480, 360],
  ["compact quiet", "moment=quiet&t=30&paused=1", 480, 360],
  ["compact agents", "t=30&paused=1&panel=agents", 480, 360],
  ["compact studios", "t=30&paused=1&studios=1", 480, 360],
];
for (const [name, query, w, h] of PAGES) {
  await check(`${name} ${w}x${h}: text 14 px and 4.5:1, targets 44 px, nothing cut`, async () => {
    const tab = await open(query, w, h);
    await tab.waitForTimeout(300); // hover and focus colours fade in
    const found = await tab.evaluate(audit);
    const wide = await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    note(`lowest text contrast ${found.least.toFixed(2)}`);
    const bad = Object.entries({ ...found, wide }).filter(
      ([k, v]) => k !== "least" && (Array.isArray(v) ? v.length : v) > 0,
    );
    assert.equal(bad.length, 0, JSON.stringify(bad));
    await tab.done();
  });
}

await check(
  "compact: whoever needs you, the panel and the buttons keep clear of each other",
  async () => {
    const tab = await open("t=30&paused=1", 480, 360);
    const got = await tab.evaluate(() => {
      const box = (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      };
      return {
        book: box(document.getElementById("book")),
        tools: box(document.getElementById("tools")),
        agents: window.taskville.boxes(),
      };
    });
    for (const a of got.agents.filter((b) => b.mood === "needs")) {
      assert.ok(!over(a.body, got.book) && !over(a.label, got.book), a.id);
      assert.ok(!over(a.body, got.tools) && !over(a.label, got.tools), a.id);
      assert.ok(a.body.y >= 0 && a.body.x >= 0 && a.body.x + a.body.w <= 480, a.id);
    }
    await tab.click("[data-next]");
    assert.match(await tab.textContent("#pins"), /11:54/);
    await tab.done();
  },
);

await check(
  "pointing at a sentence lights its agent and place; a commit lights its project",
  async () => {
    const tab = await open("t=30&paused=1");
    await tab.hover('#log .entry:has-text("windward-palette.ts")');
    await tab.waitForTimeout(80);
    const lit = () =>
      tab.evaluate(() => ({
        tags: [...document.querySelectorAll(".tag.lit b")].map((e) => e.textContent),
        signs: [...document.querySelectorAll(".sign.lit")].map((e) => e.textContent),
      }));
    assert.deepEqual(await lit(), { tags: ["11:55"], signs: ["Workshop"] });
    await tab.hover('#log .entry:has-text("new commit")');
    await tab.waitForTimeout(80);
    const commit = await lit();
    assert.deepEqual(commit.signs, ["Kite Fen"]);
    assert.deepEqual(commit.tags.sort(), ["11:52", "11:53", "11:55", "index-scout"]);
    await tab.hover('.tag:has-text("11:53")');
    await tab.waitForTimeout(80);
    assert.match(await tab.textContent("#log .entry.lit"), /canopy-layer\.ts/);
    await tab.done();
  },
);

await check("keyboard alone: N opens the request, Tab reaches Allow, Esc goes back", async () => {
  const tab = await open("t=30&paused=1");
  await tab.keyboard.press("n");
  assert.match(await tab.textContent("#pins"), /Check the canopy samples/);
  assert.equal(await tab.textContent("#pins pre"), "pnpm test -- canopy");
  await tab.focus("[data-act=allow]");
  await tab.keyboard.press("Enter");
  await tab.waitForSelector("#pins .note");
  assert.match(await tab.textContent("#pins"), /nothing was sent/);
  assert.equal(tab.asked.length, 1);
  await tab.keyboard.press("n");
  assert.match(await tab.textContent("#leaf"), /11:54/);
  await tab.keyboard.press("Escape");
  assert.equal(await tab.isVisible("#log"), true);
  await tab.keyboard.press("l");
  await tab.keyboard.press("ArrowDown");
  assert.equal(
    await tab.evaluate(() =>
      [...document.querySelectorAll("#log .entry")].indexOf(document.activeElement),
    ),
    1,
  );
  await tab.keyboard.press("a");
  assert.match(await tab.textContent("#leaf h2"), /Agents/);
  await tab.done();
});

await check("clicking an agent in the city opens it", async () => {
  const tab = await open("t=30&paused=1");
  const at = await tab.evaluate(
    () => window.taskville.boxes().find((b) => b.mood === "needs").body,
  );
  await tab.mouse.click(at.x + at.w / 2, at.y + at.h * 0.55);
  await tab.waitForTimeout(80);
  assert.match(await tab.textContent("#leaf"), /11:52 Brindlefin/);
  await tab.done();
});

await check("the watch view answers nothing and says nothing off the safe list", async () => {
  const tab = await open("t=30&paused=1&studios=1&selected=1");
  const text = await tab.evaluate(shownText);
  assert.equal(await tab.locator("[data-act]").count(), 0);
  for (const rig of ["Paper Tern", "Spool Heron", "Copper Snipe"])
    assert.ok(text.includes(rig), rig);
  assert.match(text, /Offline, last seen/);
  assert.doesNotMatch(
    text,
    /pnpm|\.ts|\.md|\/synthetic|canopy|palette|commit|Bash|Claude Code|Codex/,
  );
  await tab.done();
});

await check("privacy mode hides commands, files and agent words", async () => {
  const tab = await open("t=30&paused=1&privacy=1&selected=1");
  const text = await tab.evaluate(shownText);
  assert.doesNotMatch(text, /pnpm|\.ts|\.md|\/synthetic|canopy|palette/);
  await tab.done();
});

await check("reduced motion: idle loops hold still", async () => {
  const tab = await open("t=30", 1440, 900, { reducedMotion: "reduce" });
  assert.equal(await tab.evaluate(() => document.documentElement.hasAttribute("data-calm")), true);
  await tab.done();
});

await check("agents stand out from what is behind them, 3:1, day and night", async () => {
  for (const night of [0, 1]) {
    const shots = [];
    let boxes;
    for (const agents of [1, 0]) {
      const tab = await open(`t=30&paused=1&night=${night}&agents=${agents}&motion=reduce`);
      if (agents) boxes = await tab.evaluate(() => window.taskville.boxes());
      await tab.addStyleTag({ content: "#labels,#leads,#signs,#top{visibility:hidden}" });
      await tab.waitForTimeout(200);
      shots.push((await tab.screenshot()).toString("base64"));
      await tab.done();
    }
    const tab = await browser.newPage();
    const found = await tab.evaluate(
      async ({ shots, boxes }) => {
        const load = async (b64) => {
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const map = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
          const g = new OffscreenCanvas(map.width, map.height).getContext("2d");
          g.drawImage(map, 0, 0);
          return g.getImageData(0, 0, map.width, map.height);
        };
        const [a, b] = await Promise.all(shots.map(load));
        const lum = (d, i) => {
          const [r, g, bl] = [0, 1, 2].map((k) => {
            const v = d.data[i + k] / 255;
            return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
        };
        return boxes.map(({ id, body }) => {
          const inside = (x, y) => {
            const i = (y * a.width + x) * 4;
            return (
              Math.abs(a.data[i] - b.data[i]) +
                Math.abs(a.data[i + 1] - b.data[i + 1]) +
                Math.abs(a.data[i + 2] - b.data[i + 2]) >
              90
            );
          };
          const ratios = [];
          // Left and right edge of the figure, from the head down to the hip.
          for (let y = Math.round(body.y + body.h * 0.12); y < body.y + body.h * 0.62; y += 2) {
            const row = [];
            for (let x = Math.round(body.x - body.w * 0.3); x < body.x + body.w * 1.3; x += 1)
              if (inside(x, y)) row.push(x);
            if (row.length < 8) continue;
            for (const [edge, dir] of [
              [row[0], 1],
              [row.at(-1), -1],
            ]) {
              // The strongest step across the edge: ground, dark outline, body.
              const across = [-3, -2, -1, 0, 1, 2, 3, 4].map((o) =>
                lum(a, (y * a.width + edge + dir * o) * 4),
              );
              ratios.push((Math.max(...across) + 0.05) / (Math.min(...across) + 0.05));
            }
          }
          ratios.sort((x, y) => x - y);
          return {
            id,
            median: ratios[ratios.length >> 1],
            share: ratios.filter((r) => r >= 3).length / ratios.length,
          };
        });
      },
      { shots, boxes },
    );
    note(
      `${night ? "night" : "day"}: ${found.map((f) => `${f.median.toFixed(1)}:1 (${Math.round(f.share * 100)}%)`).join(", ")}`,
    );
    assert.ok(
      found.every((f) => f.median >= 3),
      JSON.stringify(found),
    );
    await tab.close();
  }
});

// Keep timing measurements out of functional runs. No Mac benchmarks for this study.
if (process.platform !== "darwin" && process.env.TASKVILLE_STUDY_TIMINGS === "1") {
  await check("frame cost", async () => {
    const tab = await open("moment=busy&t=30&paused=1");
    const cost = await tab.evaluate(() => {
      const times = [];
      for (let i = 0; i < 40; i += 1) {
        const from = performance.now();
        window.taskville.seek(10 + i / 2);
        times.push(performance.now() - from);
      }
      times.sort((a, b) => a - b);
      return {
        ...window.taskville.render(),
        middle: times[20].toFixed(1),
        worst: times.at(-1).toFixed(1),
      };
    });
    note(JSON.stringify(cost));
    await tab.done();
  });

  await check("the running page keeps moving smoothly while someone walks", async () => {
    const tab = await open("moment=busy&t=20");
    const gaps = await tab.evaluate(
      () =>
        new Promise((done) => {
          const list = [];
          let last = performance.now();
          const step = (now) => {
            list.push(now - last);
            last = now;
            if (list.length < 150) requestAnimationFrame(step);
            else done(list.slice(10).sort((a, b) => a - b));
          };
          requestAnimationFrame(step);
        }),
    );
    note(`frame gap middle ${gaps[70].toFixed(1)} ms, 95th ${gaps[133].toFixed(1)} ms`);
    assert.ok(gaps[70] < 20);
    await tab.done();
  });
}

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
