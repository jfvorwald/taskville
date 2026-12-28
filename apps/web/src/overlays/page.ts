import { type ComponentType, createContext } from "react";
import type { Readable } from "../audio/settings.ts";
import type { DataStore } from "../data/store.ts";

/**
 * What a page that is fed by another source than the engine says of itself, in place of what the
 * engine's page says (M12.06). The engine's page has none of this.
 */
export interface PageParts {
  /** The wordmark. */
  readonly name: string;
  /** Whether the page has something wrong to say of what feeds it. */
  readonly troubled: Readable<boolean>;
  /** Who feeds the page, where the projects stand. */
  readonly Sources: ComponentType<{ readonly small: boolean }>;
  /** What is wrong, in one sentence. */
  readonly Trouble: ComponentType;
  /** The foot's one line, where recent activity stands. */
  readonly Foot: ComponentType;
  /** Said where the list ends before everybody is in it. */
  readonly More: ComponentType;
  /** What is known of one agent. `agentId` is the city's, `ownId` the project's. */
  readonly Panel: ComponentType<{
    readonly agentId: string;
    readonly ownId: string;
    readonly store: DataStore;
  }>;
}

export const Page = createContext<PageParts | undefined>(undefined);
