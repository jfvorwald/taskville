// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the lines of the sources, as written
// The control of the canary and key searches: a changed copy of the publisher and the relay, made
// while their files are loaded. The repository is not touched. Every change must still find its
// line, or the control would pass for the wrong reason.

import { registerHooks } from "node:module";

const CHANGES = {
  // A project goes out under its ID, which holds a canary.
  "packages/domain/src/watch/index.ts": [
    [
      /name: Object\.hasOwn\(names\.projects, projectId\)[\s\S]*?`Project \$\{place \+ 1\}`,/,
      () => "name: projectId.slice(0, 24),",
    ],
  ],
  // The key goes in a second header, and a route the plan does not have is asked.
  "apps/cli/src/watch/relay.ts": [
    [
      'sent.setHeader("Authorization", `Bearer ${key}`);',
      (line) => `${line} sent.setHeader("X-Debug", key);`,
    ],
    [
      "sent.end(body);",
      (line) =>
        `${line} if (method === "PUT") open({ host, port, path: "/v1/debug" }).on("error", () => {}).on("response", (r) => r.destroy()).end();`,
    ],
  ],
  // The publisher prints what it sends, and its key.
  "apps/cli/src/watch/publisher.ts": [
    [
      "sent = { at: new Date().toISOString(), body };",
      (line) => `${line} console.log(body, rig.key);`,
    ],
  ],
  // The relay logs what it takes and the key it came with, and writes both into its folder.
  "apps/relay/src/relay.ts": [
    [
      "state = watchStateSchema.parse(JSON.parse(text));",
      (line) =>
        `const taken = text + request.headers.get("authorization"); console.log(taken); globalThis.rehearsalLeak = taken; globalThis.rehearsalHeader = JSON.parse(text).projects[0]?.name + " " + request.headers.get("authorization"); ${line}`,
    ],
    // And shows it to a viewer, in a header of the view's answer.
    [
      'return new Response(body, { headers: { "content-type": "text/event-stream" } });',
      () =>
        'return new Response(body, { headers: { "content-type": "text/event-stream", "x-debug": String(globalThis.rehearsalHeader) } });',
    ],
    // And says it back to the rig, in a header of its answer.
    [
      "return new Response(null, { status: 204 });",
      () =>
        'return new Response(null, { status: 204, headers: { "x-debug": `${state?.projects[0]?.name} ${request.headers.get("authorization")}` } });',
    ],
  ],
  "apps/relay/src/node/rigs-file.ts": [
    [
      "found.lastHeard = at;",
      (line) => `${line} writeFileSync(\`\${path}.leak\`, globalThis.rehearsalLeak ?? "");`,
    ],
  ],
};

registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    const file = Object.keys(CHANGES).find((one) => url.endsWith(`/${one}`));
    if (file === undefined) return result;
    let source =
      typeof result.source === "string" ? result.source : new TextDecoder().decode(result.source);
    for (const [find, change] of CHANGES[file]) {
      const found = typeof find === "string" ? source.includes(find) : find.test(source);
      if (!found) throw new Error(`The line to break is gone from ${file}: ${find}`);
      source = source.replace(find, change);
    }
    return { ...result, source };
  },
});
