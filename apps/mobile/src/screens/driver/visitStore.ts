import { create } from 'zustand';
import type { GiveShortHeld, VisitPin } from './visitModel';

/**
 * b1208 (visit §2.6): what the phone keeps per visit for the app run: the step the driver chose (`pin`) and the
 * reason for a short give ("Done delivering" asks it; "Finish visit" sends it). It is cleared when the visit is
 * done. A restarted app loses it: the server then answers GIVE_SHORT and the sheet asks again.
 */
export interface VisitMemory {
  pin: VisitPin | null;
  giveShort: GiveShortHeld | null;
}

const EMPTY: VisitMemory = { pin: null, giveShort: null };

interface VisitStore {
  byStop: Readonly<Record<string, VisitMemory>>;
  setPin: (stopId: string, pin: VisitPin | null) => void;
  hold: (stopId: string, giveShort: GiveShortHeld | null) => void;
  clear: (stopId: string) => void;
}

export const useVisitStore = create<VisitStore>((set) => ({
  byStop: {},
  setPin: (stopId, pin) =>
    set((state) => {
      const old = state.byStop[stopId] ?? EMPTY;
      if (old.pin === pin) return state;
      return { byStop: { ...state.byStop, [stopId]: { ...old, pin } } };
    }),
  hold: (stopId, giveShort) =>
    set((state) => {
      const old = state.byStop[stopId] ?? EMPTY;
      if (old.giveShort === giveShort) return state;
      return { byStop: { ...state.byStop, [stopId]: { ...old, giveShort } } };
    }),
  clear: (stopId) =>
    set((state) => {
      if (!state.byStop[stopId]) return state;
      const byStop = { ...state.byStop };
      delete byStop[stopId];
      return { byStop };
    }),
}));

/** The memory of one visit (the empty one when it has none). */
export function useVisitMemory(stopId: string): VisitMemory {
  return useVisitStore((state) => state.byStop[stopId] ?? EMPTY);
}
