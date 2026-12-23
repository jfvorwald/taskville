// Sentences are lists of segments, so the page can light up a name or a place inside them.
export const plain = (say) => say.map((s) => (typeof s === "string" ? s : s.text)).join("");
export const code = (text) => ({ code: true, text });
export const quote = (text) => ({ quote: true, text: `“${text}”` });
export const fileName = (path) => path.slice(path.lastIndexOf("/") + 1);

/** "4 s", "2 min", "1 h": how long ago, never rounded up. */
export function ago(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h`;
}

const SMALL = "No One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve".split(" ");
export const count = (n) => SMALL[n] ?? String(n);

/** Start times name the sessions, like trains. A taken minute adds its seconds and keeps them. */
export function tagger() {
  const taken = new Set();
  return (name, iso) => {
    const short = iso.slice(11, 16);
    const tag = taken.has(`${name} ${short}`) ? iso.slice(11, 19) : short;
    taken.add(`${name} ${tag}`);
    return tag;
  };
}
