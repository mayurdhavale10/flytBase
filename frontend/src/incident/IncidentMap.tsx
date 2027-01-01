import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Freshness, GeoPoint } from '@cockpit/protocol';
import { config } from '../config';
import { FRESH_LABEL } from './bits';
import { CATEGORY_LABEL, type Place } from './model';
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
const LABEL_SIDES = ['below', 'right', 'above', 'left'];

/** Gives each label the first side where it covers nothing else; a label with no free side is hidden. */
function arrangeLabels(root: HTMLElement): void {
  const box = (el: Element): Box => el.getBoundingClientRect();
  const hits = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  // Old data first: its warning matters more than any other name.
  const rank = (el: Element) =>
    /pin-is-(delayed|stale|disconnected)/.test(el.className) ? 0 : el.classList.contains('pin-place') ? 1 : 2;
  const pins = [...root.querySelectorAll('.pin')].sort((a, b) => rank(a) - rank(b));
  const taken: Box[] = pins.map((p) => box(p.querySelector('.pin-symbol')!));
  for (const p of pins) {
    const label = p.querySelector<HTMLElement>('.pin-label')!;
    if (!label.textContent) continue;
    const free = LABEL_SIDES.find((side) => {
      label.dataset.side = side;
      return !taken.some((t) => hits(t, box(label)));
    });
    label.dataset.side = free ?? 'none';
    if (free) taken.push(box(label));
  }
}

export function IncidentMap(props: MapProps) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layers = useRef(new Map<string, { layer: L.Marker | L.Polygon | L.Polyline; look: string }>());
  const latest = useRef(props);
  latest.current = props;

  const centred = useRef(false);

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
    m.on('zoomend moveend', () => arrangeLabels(m.getContainer()));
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
    arrangeLabels(box.current!);
  });

  // Leaflet keeps its own classes on the inner element, so React must never change that element's className.
  return (
    <div className={`incident-map${props.picking ? ' is-picking' : ''}`}>
      <div ref={box} className="incident-map-canvas" role="region" aria-label="Incident map" />
    </div>
  );
}
const avg = (n: number[]) => n.reduce((a, b) => a + b, 0) / n.length;
