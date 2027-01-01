import type { PlaceCategory } from '@cockpit/protocol';

/** Map symbols, drawn on a 24 x 24 grid. Shape carries the meaning, so they also work without colour. */
const svg = (body: string) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
const letter = (c: string) =>
  `<text x="12" y="17" text-anchor="middle" font-size="14" font-weight="800" fill="#101416">${c}</text>`;

export const PLACE_SYMBOL: Record<PlaceCategory, string> = {
  hazard: svg(
    `<path d="M12 2 23 21H1z" fill="#ffb000" stroke="#101416"/><path d="M11 9h2v6h-2zm0 7.5h2v2h-2z" fill="#101416"/>`,
  ),
  'no-go': svg(
    `<circle cx="12" cy="12" r="10.5" fill="#e5342b" stroke="#fff"/><path d="M5.5 10h13v4h-13z" fill="#fff"/>`,
  ),
  // A circled S is the standard incident-command symbol for a staging area.
  staging: svg(`<circle cx="12" cy="12" r="10.5" fill="#f2f4f1" stroke="#101416"/>${letter('S')}`),
  person: svg(
    `<path d="M2 2h20v20H2z" fill="#ffb000" stroke="#101416"/><circle cx="12" cy="8" r="3" fill="#101416"/><path d="M6.5 19c0-4 2.200-6.500 5.500-6.500s5.500 2.500 5.500 6.500z" fill="#101416"/>`,
  ),
  search: svg(
    `<path d="M2 2h20v20H2z" fill="#f2f4f1" stroke="#101416"/><circle cx="10.500" cy="10.500" r="4.500" fill="none" stroke="#101416" stroke-width="2.200"/><path d="m14 14 4.500 4.500" stroke="#101416" stroke-width="2.600"/>`,
  ),
  incident: svg(
    `<path d="M2 2h20v20H2z" fill="#e5342b" stroke="#fff"/><path d="m7 7 10 10M17 7 7 17" stroke="#fff" stroke-width="3"/>`,
  ),
  note: svg(
    `<path d="M2 2h20v20H2z" fill="#f2f4f1" stroke="#101416"/><path d="M6 8h12M6 12h12M6 16h7" stroke="#101416" stroke-width="2"/>`,
  ),
};

/** Points the way the drone is heading. */
export const DRONE_SYMBOL = (heading: number | null) =>
  heading === null
    ? svg('<circle cx="12" cy="12" r="8" class="body"/>')
    : svg(
        `<path d="M12 1.500 20.500 22 12 17.500 3.500 22z" class="body" transform="rotate(${Math.round(heading)} 12 12)"/>`,
      );
export const PERSON_SYMBOL = svg('<circle cx="12" cy="12" r="7.500" class="body"/>');
export const CORNER_SYMBOL = svg('<circle cx="12" cy="12" r="5" fill="#fff" stroke="#101416" stroke-width="2"/>');
