import { createContext } from "react";
import type { CardListProps } from "../miniature/list.ts";

// M11.18: where the list reads what a card would say of each person: their project and, for a
// request, where it can be answered. The page gives it what it gives the cards.

export const ListSource = createContext<Pick<
  CardListProps,
  "store" | "projects" | "connectionOf"
> | null>(null);
