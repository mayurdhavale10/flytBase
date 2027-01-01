import { create } from 'zustand';
import type { ContextRef, GeoPoint, PlaceKind } from '@cockpit/protocol';

export type Tab = 'summary' | 'drones' | 'people' | 'messages' | 'log';
/** What a tap on the map means right now. */
export type MapMode =
  | { type: 'browse' }
  | { type: 'draw'; kind: PlaceKind; points: GeoPoint[]; placeId?: string }
  | { type: 'move-incident' };
export interface Draft {
  text: string;
  to: 'all' | string[];
  urgent: boolean;
  ref?: ContextRef;
}
export const emptyDraft: Draft = { text: '', to: 'all', urgent: false };

interface UiStore {
  tab: Tab;
  /** Phone only: the map fills the screen. */
  mapOnly: boolean;
  mode: MapMode;
  droneId: string | null;
  placeId: string | null;
  focus: { point: GeoPoint; n: number } | null;
  draft: Draft;
  /** The "Who are you?" question is open; runs once it is answered. */
  asking: (() => void) | null;
}
const initial: UiStore = {
  tab: 'summary',
  mapOnly: false,
  mode: { type: 'browse' },
  droneId: null,
  placeId: null,
  focus: null,
  draft: emptyDraft,
  asking: null,
};
export const useUi = create<UiStore>(() => initial);
export const ui = {
  reset: () => useUi.setState(initial),
  show: (tab: Tab) => useUi.setState({ tab, mapOnly: false }),
  focus: (point: GeoPoint) => useUi.setState((s) => ({ focus: { point, n: (s.focus?.n ?? 0) + 1 } })),
  compose: (draft: Partial<Draft>) =>
    useUi.setState({ tab: 'messages', mapOnly: false, draft: { ...emptyDraft, ...draft } }),
  mode: (mode: MapMode) => useUi.setState(mode.type === 'browse' ? { mode } : { mode, mapOnly: true }),
};
