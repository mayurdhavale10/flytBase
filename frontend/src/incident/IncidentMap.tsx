import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Freshness, GeoPoint } from '@cockpit/protocol';
import { config } from '../config';
import { FRESH_LABEL } from './bits';
import { CATEGORY_LABEL, clockTime, type IncidentState, type Place } from './model';
import { CORNER_SYMBOL, DRONE_SYMBOL, PERSON_SYMBOL, PLACE_SYMBOL } from './symbols';

export interface MapDrone {
  id: string;
  name: string;
  location: GeoPoint;
  heading: number | null;
  freshness: Freshness;
  selected: boolean;
}
export interface MapPerson {
  id: string;
  name: string;
  location: GeoPoint;
  freshness: Freshness;
  me: boolean;
}
export interface MapProps {
  incident: GeoPoint | null;
  /** Where it was before, so a move can be seen and not only read. */
  earlier?: IncidentState['earlier'];
  drones: MapDrone[];
  people: MapPerson[];
  places: Place[];
  /** Points placed so far while drawing. */
  drawing?: GeoPoint[];
  focus?: { point: GeoPoint; n: number } | null;
  picking?: boolean;
  onPick?: (p: GeoPoint) => void;
  onDrone?: (id: string) => void;
  onPlace?: (id: string) => void;
}

const AREA_COLOR: Record<string, string> = {
  'no-go': '#e5342b',
  incident: '#e5342b',
  hazard: '#ffb000',
  person: '#ffb000',
  search: '#f2f4f1',
  staging: '#f2f4f1',
  note: '#f2f4f1',
};
const at = (p: GeoPoint): L.LatLngTuple => [p.latitude, p.longitude];
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The centre of every pin is the exact position. */
const pin = (cls: string, symbol: string, label: string) =>
  L.divIcon({
    className: '',
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    html: `<div class="pin ${cls}"><span class="pin-symbol">${symbol}</span><span class="pin-label">${esc(label)}</span></div>`,
  });

type Box = { left: number; top: number; right: number; bottom: number };
/** Where a label sits next to its 34 px pin. Must match .pin-label[data-side] in incident.css. */
const LABEL_SIDES: [side: string, place: (w: number, h: number) => [x: number, y: number]][] = [
  ['below', (w) => [17 - w / 2, 32]],
  ['right', () => [33, 8]],
  ['above', (w, h) => [17 - w / 2, 2 - h]],
  ['left', (w) => [1 - w, 8]],
];

/**
 * Gives each label the first side where it covers nothing else; a label with no free side is hidden.
 * All measuring happens before any change: mixing the two makes the browser lay the page out again for
 * every label, which kept a page with 25 people completely busy.
 */
function arrangeLabels(root: HTMLElement): void {
  if (root.clientHeight === 0) return;
  const hits = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  // Old data first: its warning matters more than any other name.
  const rank = (el: Element) =>
    /pin-is-(delayed|stale|disconnected)/.test(el.className) ? 0 : el.classList.contains('pin-place') ? 1 : 2;
  const pins = [...root.querySelectorAll('.pin')]
    .sort((a, b) => rank(a) - rank(b))
    .map((el) => {
      const label = el.querySelector<HTMLElement>('.pin-label')!;
      return { label, at: el.getBoundingClientRect(), w: label.offsetWidth, h: label.offsetHeight };
    });
  const taken: Box[] = pins.map(({ at }) => ({
    left: at.left + 4,
    top: at.top + 4,
    right: at.right - 4,
    bottom: at.bottom - 4,
  }));
  const sides = pins.map(({ label, at, w, h }) => {
    if (!label.textContent) return 'none';
    for (const [side, place] of LABEL_SIDES) {
      const [x, y] = place(w, h);
      const box = { left: at.left + x, top: at.top + y, right: at.left + x + w, bottom: at.top + y + h };
      if (taken.some((t) => hits(t, box))) continue;
      taken.push(box);
      return side;
    }
    return 'none';
  });
  pins.forEach(({ label }, n) => {
    if (label.dataset.side !== sides[n]) label.dataset.side = sides[n];
  });
}

export function IncidentMap(props: MapProps) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layers = useRef(new Map<string, { layer: L.Marker | L.Polygon | L.Polyline; look: string }>());
  const latest = useRef(props);
  latest.current = props;

  const centred = useRef(false);
  // At most once per screen refresh, however many updates arrive.
  const frame = useRef(0);
  const arrangeSoon = useRef(() => {
    frame.current ||= requestAnimationFrame(() => {
      frame.current = 0;
      if (map.current) arrangeLabels(map.current.getContainer());
    });
  });

  useEffect(() => {
    centred.current = false;
    const m = L.map(box.current!, { zoomControl: false, attributionControl: true }).setView([20, 0], 2);
    L.control.zoom({ position: 'topright' }).addTo(m);
    const osm = config.mapTiles === 'osm';
    L.tileLayer(
      osm ? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png' : 'https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
      {
        subdomains: osm ? 'abc' : '0123',
        maxZoom: 21,
        maxNativeZoom: osm ? 19 : 20,
        attribution: osm ? '© OpenStreetMap contributors' : 'Google',
      },
    ).addTo(m);
    m.on('zoomend moveend', () => arrangeSoon.current());
    m.on('click', (e) => latest.current.onPick?.({ latitude: e.latlng.lat, longitude: e.latlng.lng }));
    const resize = new ResizeObserver(() => m.invalidateSize());
    resize.observe(box.current!);
    map.current = m;
    const drawn = layers.current;
    return () => {
      resize.disconnect();
      m.remove();
      drawn.clear();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    if (!props.incident || centred.current || !map.current) return;
    centred.current = true;
    map.current.setView(at(props.incident), 16);
  }, [props.incident]);
  useEffect(() => {
    // Leaflet has no public setting for this.
    const drag = (map.current?.dragging as unknown as { _draggable?: L.Draggable })._draggable;
    if (drag) L.setOptions(drag, { clickTolerance: props.picking ? SLIP.picking : SLIP.browsing });
  }, [props.picking]);
  useEffect(() => {
    if (props.focus)
      map.current?.setView(at(props.focus.point), Math.max(map.current.getZoom(), 17), { animate: false });
  }, [props.focus]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const wanted = new Set<string>();

    const marker = (
      key: string,
      where: GeoPoint,
      title: string,
      icon: () => L.DivIcon,
      look: string,
      onClick?: () => void,
      z = 0,
    ) => {
      wanted.add(key);
      let item = layers.current.get(key);
      if (!item) {
        const layer = L.marker(at(where), {
          icon: icon(),
          title,
          alt: title,
          zIndexOffset: z,
          keyboard: !!onClick,
        }).addTo(m);
        if (onClick) layer.on('click', () => (latest.current.picking ? latest.current.onPick?.(where) : onClick()));
        item = { layer, look };
        layers.current.set(key, item);
      }
      const layer = item.layer as L.Marker;
      layer.setLatLng(at(where));
      if (item.look !== look) {
        item.look = look;
        layer.setIcon(icon());
      }
      const el = layer.getElement();
      el?.setAttribute('aria-label', title);
      el?.setAttribute('title', title);
      el?.setAttribute('data-marker', key);
    };
    const shape = (key: string, points: GeoPoint[], color: string, closed: boolean) => {
      wanted.add(key);
      const look = JSON.stringify([points, color]);
      const item = layers.current.get(key);
      if (item?.look === look) return;
      item?.layer.remove();
      const style: L.PolylineOptions = {
        color,
        weight: 3,
        fillOpacity: 0.2,
        interactive: false,
        dashArray: closed ? undefined : '6 6',
      };
      const layer = closed ? L.polygon(points.map(at), style) : L.polyline(points.map(at), style);
      layer.addTo(m);
      layer.getElement()?.setAttribute('data-area', key);
      layers.current.set(key, { layer, look });
    };

    const earlier = props.earlier ?? [];
    if (props.incident && earlier.length > 0)
      shape('incident-path', [...earlier.map((p) => p.point), props.incident], '#e5342b', false);
    earlier.forEach((p, i) =>
      marker(
        `incident-was:${i}`,
        p.point,
        `The incident was here until ${clockTime(p.until)}`,
        () => pin('pin-place pin-past', PLACE_SYMBOL.incident, `Until ${clockTime(p.until)}`),
        '',
        undefined,
        -200,
      ),
    );
    if (props.incident)
      marker(
        'incident',
        props.incident,
        'Incident location',
        () => pin('pin-place', PLACE_SYMBOL.incident, 'Incident'),
        '',
        undefined,
        -100,
      );
    for (const p of props.places) {
      if (p.removed) continue;
      const title = `${CATEGORY_LABEL[p.category]}: ${p.label}`;
      if (p.kind === 'area') shape(`area:${p.id}`, p.points, AREA_COLOR[p.category], true);
      // An area's label sits at the middle of its corners.
      const mid = { latitude: avg(p.points.map((q) => q.latitude)), longitude: avg(p.points.map((q) => q.longitude)) };
      marker(
        `place:${p.id}`,
        mid,
        title,
        () => pin('pin-place', PLACE_SYMBOL[p.category], p.label),
        title,
        () => latest.current.onPlace?.(p.id),
      );
    }
    for (const p of props.people) {
      const title = `${p.name}${p.me ? ' (you)' : ''}, ${FRESH_LABEL[p.freshness]}`;
      const label = `${p.freshness === 'live' ? '' : `${FRESH_LABEL[p.freshness]}, `}${p.me ? 'You' : p.name}`;
      marker(
        `person:${p.id}`,
        p.location,
        title,
        () => pin(`pin-person pin-is-${p.freshness}`, PERSON_SYMBOL, label),
        title,
        undefined,
        100,
      );
    }
    for (const d of props.drones) {
      const title = `${d.name}, ${FRESH_LABEL[d.freshness]}`;
      // The state comes first, so a crowded map hides the name before it hides the warning.
      const label = `${d.freshness === 'live' ? '' : `${FRESH_LABEL[d.freshness]}, `}${d.name}`;
      marker(
        `drone:${d.id}`,
        d.location,
        title,
        () =>
          pin(`pin-drone pin-is-${d.freshness}${d.selected ? ' pin-selected' : ''}`, DRONE_SYMBOL(d.heading), label),
        `${title}${Math.round(d.heading ?? -1)}${d.selected}`,
        () => latest.current.onDrone?.(d.id),
        200,
      );
    }
    const drawing = props.drawing ?? [];
    if (drawing.length > 1) shape('drawing', drawing, '#ffffff', drawing.length > 2);
    drawing.forEach((p, i) =>
      marker(`corner:${i}`, p, `Corner ${i + 1}`, () => pin('pin-corner', CORNER_SYMBOL, ''), ''),
    );

    for (const [key, item] of layers.current) {
      if (wanted.has(key)) continue;
      item.layer.remove();
      layers.current.delete(key);
    }
    arrangeSoon.current();
  });

  // Leaflet keeps its own classes on the inner element, so React must never change that element's className.
  return (
    <div className={`incident-map${props.picking ? ' is-picking' : ''}`}>
      <div ref={box} className="incident-map-canvas" role="region" aria-label="Incident map" />
    </div>
  );
}
/** How far a finger or mouse may slip and still count as a tap, in pixels. Leaflet allows 3, too few for gloves. */
const SLIP = { browsing: 3, picking: 15 };
const avg = (n: number[]) => n.reduce((a, b) => a + b, 0) / n.length;
