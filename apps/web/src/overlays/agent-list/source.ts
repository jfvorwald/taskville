import { createContext } from "react";
import type { LabelStore } from "../../city/movement/labels.ts";
import type { ProjectsSource } from "../../wiring/agentWords.ts";
import type { CardListProps } from "../miniature/list.ts";

// M11.18: where the list reads what a card would say of each person: their project and, for a
// request, where it can be answered. The page gives it what it gives the cards. Its rows are the
// city's unless the city shows only part of what the list holds (M11.19).

export const ListSource = createContext<
  | (Pick<CardListProps, "store" | "projects" | "connectionOf"> & {
      readonly labels?: LabelStore | undefined;
      /** The city's projects, also while a recording is shown: the header's filters follow them. */
      readonly listed?: ProjectsSource | undefined;
    })
  | null
>(null);
