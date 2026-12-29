import { forgetColoursOf } from "../city/agents/identity.ts";
import { forgetProjectNumbers } from "../data/identity.ts";
import { forgetOnPage } from "../data/naming.ts";
import { forgetNumbersOf } from "../overlays/miniature/list.ts";

// M12.06: what the city remembers by agent and project outlives them, which on an engine's page is
// what keeps a number and a colour in place. A rig may give new IDs for as long as the page is
// open, so this page forgets whoever nobody tells of any more.

export interface Stays {
  agent(projectId: string, agentId: string): boolean;
  project(projectId: string): boolean;
}

export function forgetUntold(stays: Stays): void {
  forgetOnPage(stays.agent);
  forgetProjectNumbers(stays.project);
  forgetColoursOf(stays.project);
  forgetNumbersOf(stays.project);
}
