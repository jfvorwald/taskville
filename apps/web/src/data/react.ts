import { useStore } from "zustand";
import { type DataState, type DataStore, dataStore } from "./store.ts";

/** Reads from the app-wide data store. Select narrowly: `useData((s) => s.counts)`. */
export function useData<T>(selector: (state: DataState) => T, store: DataStore = dataStore): T {
  return useStore(store, selector);
}
