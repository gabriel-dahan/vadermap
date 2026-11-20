// Walking routes between invaders: selection of stops, the route tray (#route-tray, see map.html) and the route
// drawn on the map (line + numbered stops + highlight rings). The itinerary itself comes from POST /api/route
// (Valhalla on FOSSGIS, proxied by the backend).
//
// The map layers are declared through VaderMap.registerOverlay(): they live in the style object, so they survive
// Plan / Sombre / Satellite switches, 3D and filter changes. Construct before VaderMap.init(), then call attach().
import { toast } from '../ui/modals.js';
import { formatInvaderName } from '../utils.js';
import { ICON_SIZE } from './config.js';
import { STOP_IMAGE_PREFIX } from './styles.js';

export const MAX_ROUTE_POINTS = 10;
const STORAGE_KEY = 'vadermap.route';
const LINE_SOURCE = 'route';
const STOPS_SOURCE = 'route-stops';
export const ROUTE_LAYERS = {
    casing: 'route-casing', line: 'route-line', ring: 'route-stop-ring', badge: 'route-stop-badge',
};
/** Neon violet of --vm-primary and its darker casing (the map canvas cannot read CSS variables). */
const LINE_COLOR = '#7c59fa';
const CASING_COLOR = '#2f1a94';
const RING_COLOR = '#a58cff';
const EMPTY = { type: 'FeatureCollection', features: [] };

const ICONS = {
    add: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8 18h6a3.5 3.5 0 0 0 0-7h-4a3.5 3.5 0 0 1 0-7h6"/></svg>',
    remove: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 12h14"/></svg>',
    up: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 14l6-6 6 6"/></svg>',
    down: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 10l6 6 6-6"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    me: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="3.5"/><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4"/></svg>',
    check: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square"><path d="M3 8.5l3 3 7-7"/></svg>',
    wand: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19L16 8M14 6l1-3 1 3 3 1-3 1-1 3-1-3-3-1zM6 6l.6 1.4L8 8l-1.4.6L6 10l-.6-1.4L4 8l1.4-.6z"/></svg>',
};

function prefersReducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** "2,4 km" (one decimal, French decimal comma). */
export function formatKm(km) {
    return `${km.toFixed(1).replace('.', ',')} km`;
}

/** "850 m" under a kilometre, else "1,2 km" (per-leg detail). */
function formatLeg(km) {
    return km < 1 ? `${Math.max(10, Math.round(km * 100) * 10)} m` : formatKm(km);
}

/** "12 min" / "1 h 05". */
export function formatDuration(seconds) {
    const total = Math.max(1, Math.round(seconds / 60));
    if (total < 60) return `${total} min`;
    const h = Math.floor(total / 60), m = total % 60;
    return `${h} h ${String(m).padStart(2, '0')}`;
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export class RoutePlanner {
    /** @param {import('./vadermap.js').VaderMap} vaderMap */
    constructor(vaderMap) {
        this.vm = vaderMap;
        this.stops = [];          // invader database ids, in order
        this.fromMe = false;      // start from the user's position (only effective once a fix exists)
        this.optimize = false;
        this.result = null;       // {coordinates, distance_km, duration_s, legs: Map(id -> {distance_km, duration_s})}
        this.loading = false;
        this.open = false;
        this.collapsed = false;
        this._rev = 0;            // bumped on every change of the inputs: stale responses are dropped
        this._lineData = EMPTY;
        this._stopsData = EMPTY;
        this._listeners = new Set();
        this._restore();

        vaderMap.registerOverlay({
            sources: () => ({
                [LINE_SOURCE]: { type: 'geojson', data: this._lineData },
                [STOPS_SOURCE]: { type: 'geojson', data: this._stopsData },
            }),
            layers: slot => this._layers(slot),
        });
        vaderMap.popupActions.push(invader => this._popupAction(invader));
    }

    // ------------------------------------------------------------------------------------------ map layers

    _layers(slot) {
        const upright = { 'icon-pitch-alignment': 'viewport', 'icon-rotation-alignment': 'viewport' };
        const width = (a, b) => ['interpolate', ['linear'], ['zoom'], 10, a, 16, b, 19, b * 1.5];
        if (slot === 'route') {
            const layout = { 'line-join': 'round', 'line-cap': 'round' };
            return [
                {
                    id: ROUTE_LAYERS.casing, type: 'line', source: LINE_SOURCE, layout,
                    paint: { 'line-color': CASING_COLOR, 'line-width': width(6, 10), 'line-opacity': 0.9 },
                },
                {
                    id: ROUTE_LAYERS.line, type: 'line', source: LINE_SOURCE, layout,
                    paint: { 'line-color': LINE_COLOR, 'line-width': width(3.5, 6) },
                },
            ];
        }
        if (slot === 'selection') {
            return [{
                id: ROUTE_LAYERS.ring, type: 'circle', source: STOPS_SOURCE,
                paint: {
                    'circle-radius': ICON_SIZE / 2 + 5,
                    'circle-color': LINE_COLOR,
                    'circle-opacity': 0.14,
                    'circle-stroke-color': RING_COLOR,
                    'circle-stroke-width': 2.5,
                    'circle-stroke-opacity': 0.95,
                    'circle-pitch-alignment': 'viewport',
                },
            }];
        }
        if (slot === 'top') {
            return [{
                id: ROUTE_LAYERS.badge, type: 'symbol', source: STOPS_SOURCE,
                layout: {
                    'icon-image': ['concat', STOP_IMAGE_PREFIX, ['to-string', ['get', 'n']]],
                    'icon-offset': [ICON_SIZE / 2 - 3, -(ICON_SIZE / 2 - 3)],
                    'icon-allow-overlap': true,
                    'icon-ignore-placement': true,
                    'symbol-sort-key': ['get', 'n'],
                    ...upright,
                },
            }];
        }
        return [];
    }

    _publishMapData() {
        const coords = this.result?.coordinates;
        this._lineData = coords?.length > 1
            ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } }
            : EMPTY;
        const features = [];
        this.stops.forEach((id, i) => {
            const inv = this.vm.getInvaderByDbId(id);
            if (!inv) return;
            features.push({
                type: 'Feature', properties: { id, n: i + 1 },
                geometry: { type: 'Point', coordinates: [inv.lng, inv.lat] },
            });
        });
        this._stopsData = { type: 'FeatureCollection', features };
        const map = this.vm.map;
        map?.getSource(LINE_SOURCE)?.setData(this._lineData);
        map?.getSource(STOPS_SOURCE)?.setData(this._stopsData);
    }

    // ------------------------------------------------------------------------------------------ state

    onChange(callback) {
        this._listeners.add(callback);
        return () => this._listeners.delete(callback);
    }

    get count() { return this.stops.length; }

    has(id) { return this.stops.includes(id); }

    _useMe() { return this.fromMe && this.vm.getUserPosition() !== null; }

    _maxStops() { return MAX_ROUTE_POINTS - (this._useMe() ? 1 : 0); }

    _restore() {
        try {
            const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');
            if (!saved) return;
            if (Array.isArray(saved.ids)) this.stops = saved.ids.filter(Number.isInteger).slice(0, MAX_ROUTE_POINTS);
            this.fromMe = saved.fromMe === true;
            this.optimize = saved.optimize === true;
        } catch { /* private mode / corrupted value: start empty */ }
    }

    _persist() {
        try {
            sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ ids: this.stops, fromMe: this.fromMe, optimize: this.optimize }));
        } catch { /* not remembered */ }
    }

    /** Inputs changed: the drawn route is obsolete. */
    _changed() {
        this._rev++;
        this.result = null;
        this._persist();
        this._publishMapData();
        this._render();
        this._syncPopupButtons();
        for (const cb of [...this._listeners]) cb(this);
    }

    add(id) {
        if (this.has(id)) return true;
        if (this.stops.length >= this._maxStops()) {
            toast(`Un itinéraire est limité à ${MAX_ROUTE_POINTS} points.`, { variant: 'error' });
            this.setOpen(true);
            return false;
        }
        this.stops.push(id);
        this.collapsed = false;
        this.vm.nudgePopup();
        this.setOpen(true);
        this._changed();
        return true;
    }

    remove(id) {
        const i = this.stops.indexOf(id);
        if (i < 0) return;
        this.stops.splice(i, 1);
        this._changed();
    }

    toggle(id) {
        if (this.has(id)) this.remove(id); else this.add(id);
    }

    move(id, delta) {
        const i = this.stops.indexOf(id), j = i + delta;
        if (i < 0 || j < 0 || j >= this.stops.length) return;
        [this.stops[i], this.stops[j]] = [this.stops[j], this.stops[i]];
        this._changed();
    }

    clear() {
        this.stops = [];
        this._changed();
    }

    setOpen(open) {
        this.open = Boolean(open);
        if (this.tray) this.tray.hidden = !this.open;
        this._render();
        for (const cb of [...this._listeners]) cb(this);
    }

    // ------------------------------------------------------------------------------------------ popup action

    _popupAction(invader) {
        // phones: fold the list while a popup is open, so both fit between the top bar and the bottom bars
        if (this.open && this.stops.length && !this.collapsed && window.matchMedia('(max-width: 640px)').matches) {
            queueMicrotask(() => {
                this.collapsed = true;
                this._render();
                this.vm.nudgePopup();
            });
        }
        const btn = el('button', 'vm-btn vm-popup-route');
        btn.type = 'button';
        btn.dataset.invaderId = String(invader.id);
        this._paintPopupButton(btn);
        btn.addEventListener('click', () => {
            this.toggle(invader.id);
            // phones: the tray takes the room of the popup, which has done its job
            if (window.matchMedia('(max-width: 640px)').matches) this.vm.closePopup();
        });
        return btn;
    }

    _paintPopupButton(btn) {
        const on = this.has(Number(btn.dataset.invaderId));
        btn.setAttribute('aria-pressed', String(on));
        btn.classList.toggle('is-selected', on);
        btn.innerHTML = on ? ICONS.remove : ICONS.add;
        btn.append(on ? "Retirer de l'itinéraire" : "Ajouter à l'itinéraire");
    }

    _syncPopupButtons() {
        for (const btn of document.querySelectorAll('.vm-popup-route')) this._paintPopupButton(btn);
    }

    // ------------------------------------------------------------------------------------------ tray

    /** Binds the tray markup of map.html. Call after VaderMap.init(). */
    attach() {
        const $ = id => document.getElementById(id);
        this.tray = $('route-tray');
        this.$ = {
            collapse: $('route-collapse'), count: $('route-count'), summary: $('route-summary'),
            distance: $('route-distance'), duration: $('route-duration'), close: $('route-close'),
            body: $('route-body'), hint: $('route-hint'), list: $('route-list'), options: $('route-options'),
            me: $('route-from-me'), optimize: $('route-optimize'), note: $('route-note'),
            compute: $('route-compute'), clear: $('route-clear'),
        };
        const { $: d } = this;
        d.close.addEventListener('click', () => this.setOpen(false));
        d.collapse.addEventListener('click', () => { this.collapsed = !this.collapsed; this._render(); });
        d.me.addEventListener('click', () => this._toggleMe());
        d.optimize.addEventListener('click', () => {
            this.optimize = !this.optimize;
            this._changed();
        });
        d.compute.addEventListener('click', () => this.compute());
        d.clear.addEventListener('click', () => this.clear());
        this.tray.addEventListener('keydown', e => {
            if (e.key === 'Escape') { this.setOpen(false); e.stopPropagation(); }
        });
        this.vm.onPositionChange(() => this._syncMe());
        this.vm.onDataChange(() => this._onData());
        this._onData();
        this.tray.hidden = !this.open;
    }

    /** The invaders may have been reloaded (renamed, deleted...): prune the missing ones, refresh the labels. */
    _onData() {
        const known = this.stops.filter(id => this.vm.getInvaderByDbId(id));
        if (known.length !== this.stops.length) {
            this.stops = known;
            this._changed();
        } else {
            this._publishMapData();
            this._render();
        }
    }

    _toggleMe() {
        if (!this.fromMe && this.stops.length >= MAX_ROUTE_POINTS) {
            toast(`Un itinéraire est limité à ${MAX_ROUTE_POINTS} points.`, { variant: 'error' });
            return;
        }
        this.fromMe = !this.fromMe;
        this._changed();
    }

    _syncMe() {
        const has = this.vm.getUserPosition() !== null;
        if (this.$ && this.$.me.hidden === has) this._render();
    }

    _render() {
        const d = this.$;
        if (!d) return;
        const n = this.stops.length;
        const useMe = this._useMe();
        const hasPosition = this.vm.getUserPosition() !== null;

        this.tray.classList.toggle('is-collapsed', this.collapsed && n > 0);
        this.tray.classList.toggle('is-empty', n === 0);
        this.tray.classList.toggle('is-loading', this.loading);
        this.tray.classList.toggle('has-result', Boolean(this.result));
        d.collapse.setAttribute('aria-expanded', String(!(this.collapsed && n > 0)));
        d.count.textContent = `${n}/${MAX_ROUTE_POINTS}`;
        d.hint.hidden = n > 0;
        d.list.hidden = n === 0;
        d.options.hidden = n === 0;

        d.me.hidden = !hasPosition;
        d.me.setAttribute('aria-pressed', String(useMe));
        d.optimize.setAttribute('aria-pressed', String(this.optimize));
        d.note.hidden = !(this.optimize && n + (useMe ? 1 : 0) >= 3);

        const total = n + (useMe ? 1 : 0);
        d.compute.disabled = total < 2 || this.loading;
        d.clear.disabled = n === 0 || this.loading;
        d.compute.querySelector('.vm-route-compute-label').textContent = this.loading ? 'Calcul…' : 'Calculer';

        const r = this.result;
        d.summary.hidden = !r;
        if (r) {
            d.distance.textContent = formatKm(r.distance_km);
            d.duration.textContent = formatDuration(r.duration_s);
        }

        d.list.replaceChildren(...this._rows(useMe));
    }

    _rows(useMe) {
        const rows = [];
        if (useMe) {
            const li = el('li', 'vm-tray-stop is-me');
            const badge = el('span', 'vm-stop-badge is-me');
            badge.innerHTML = ICONS.me;
            const text = el('span', 'vm-tray-stop-text');
            text.append(el('span', 'vm-tray-stop-name', 'Ma position'), el('span', 'vm-tray-stop-sub', 'Départ'));
            li.append(badge, text);
            rows.push(li);
        }
        this.stops.forEach((id, i) => {
            const inv = this.vm.getInvaderByDbId(id);
            if (!inv) return;
            const li = el('li', 'vm-tray-stop');
            li.dataset.invaderId = String(id);
            const badge = el('span', 'vm-stop-badge vm-display', String(i + 1));
            const text = el('span', 'vm-tray-stop-text');
            const name = el('span', 'vm-tray-stop-name vm-mono', formatInvaderName(inv));
            text.append(name);
            const leg = this.result?.legs.get(id);
            if (leg) {
                text.append(el('span', 'vm-tray-stop-sub', `${formatLeg(leg.distance_km)} · ${formatDuration(leg.duration_s)}`));
            }
            const label = formatInvaderName(inv);
            const mk = (cls, icon, title, onClick, disabled = false) => {
                const b = el('button', `vm-btn vm-btn-ghost vm-btn-icon vm-tray-btn ${cls}`);
                b.type = 'button';
                b.innerHTML = icon;
                b.title = `${title} : ${label}`;
                b.setAttribute('aria-label', `${title} : ${label}`);
                b.disabled = disabled;
                b.addEventListener('click', onClick);
                return b;
            };
            li.append(
                badge, text,
                mk('is-up', ICONS.up, 'Monter', () => this._moveFocus(id, -1, 'is-up'), i === 0),
                mk('is-down', ICONS.down, 'Descendre', () => this._moveFocus(id, 1, 'is-down'), i === this.stops.length - 1),
                mk('is-remove', ICONS.remove, 'Retirer', () => this.remove(id)),
            );
            rows.push(li);
        });
        return rows;
    }

    _moveFocus(id, delta, cls) {
        this.move(id, delta);
        const row = this.$.list.querySelector(`[data-invader-id="${id}"]`);
        const btn = row?.querySelector(`.${cls}:not(:disabled)`) ?? row?.querySelector('.is-remove');
        btn?.focus();
    }

    // ------------------------------------------------------------------------------------------ itinerary

    async compute() {
        if (this.loading) return;
        const points = [];
        if (this._useMe()) {
            const p = this.vm.getUserPosition();
            points.push({ kind: 'me', lat: p.lat, lng: p.lng });
        }
        for (const id of this.stops) {
            const inv = this.vm.getInvaderByDbId(id);
            if (inv) points.push({ kind: 'invader', id, lat: inv.lat, lng: inv.lng });
        }
        if (points.length < 2) {
            toast('Ajoutez au moins deux points.', { variant: 'error' });
            return;
        }
        const rev = this._rev;
        this.loading = true;
        this._render();
        let data = null;
        try {
            const response = await fetch('/api/route', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ points: points.map(p => [p.lat, p.lng]), optimize: this.optimize }),
            });
            try { data = await response.json(); } catch { data = null; }
            if (!response.ok || !data || data.error || !data.geometry) {
                throw new Error(data?.error || 'Itinéraire indisponible pour le moment.');
            }
        } catch (err) {
            this.loading = false;
            this._render();
            if (rev === this._rev) {
                const offline = err instanceof TypeError;
                toast(offline ? 'Connexion impossible : vérifiez votre réseau.' : err.message, { variant: 'error' });
            }
            return;
        }
        this.loading = false;
        if (rev !== this._rev) { this._render(); return; } // the selection changed meanwhile

        const ordered = data.order.map(i => points[i]).filter(Boolean);
        const legs = new Map();
        ordered.forEach((p, j) => { if (j > 0 && p.kind === 'invader' && data.legs[j - 1]) legs.set(p.id, data.legs[j - 1]); });
        this.stops = ordered.filter(p => p.kind === 'invader').map(p => p.id);
        this._persist();
        this.result = {
            coordinates: data.geometry.coordinates, distance_km: data.distance_km, duration_s: data.duration_s, legs,
        };
        if (window.matchMedia('(max-width: 640px)').matches) this.collapsed = true;
        this.vm.closePopup();
        this._publishMapData();
        this._render();
        for (const cb of [...this._listeners]) cb(this);
        requestAnimationFrame(() => this.fit());
    }

    /** Fits the camera on the drawn route, leaving room for the bars and the tray. */
    fit() {
        const coords = this.result?.coordinates;
        if (!coords?.length) return;
        let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
        for (const [x, y] of coords) {
            w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y);
        }
        this.vm.map.fitBounds([[w, s], [e, n]], {
            padding: this.vm.overlayPadding(24), maxZoom: 17.5, duration: prefersReducedMotion() ? 0 : 700,
        });
    }
}
