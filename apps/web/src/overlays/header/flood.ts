// M12.06: a page fed by several computers can be told of very many requests at once, or of one
// agent again and again. It tells of each agent once in a minute, and of more than a handful at
// once in one notice that says how many. The engine's page does neither.

/** As many as are still told one by one. */
export const HANDFUL = 5;
const PER_AGENT_MS = 60_000;

/** Lets through what is of an agent that has not been told of within the last minute. */
export function createFlood(now: () => number = () => Date.now()) {
  const told = new Map<string, number>();
  return <T extends { readonly projectId: string; readonly agentId: string }>(
    requests: readonly T[],
  ): T[] => {
    const at = now();
    for (const [agent, when] of told) if (at - when >= PER_AGENT_MS) told.delete(agent);
    return requests.filter(({ projectId, agentId }) => {
      const agent = JSON.stringify([projectId, agentId]);
      if (told.has(agent)) return false;
      told.set(agent, at);
      return true;
    });
  };
}
