// Routes between invaders (walk / bike), built around the NAMED, SHARED routes of the server (routestore.js).
// The tray (#route-tray, see map.html) shows MY VIEW of the active route, the line comes from POST /api/route
// (Valhalla on FOSSGIS, proxied and chunked by the backend) and is drawn with numbered stops on the map.
//
// My view = the shared stops, in the shared order, minus my "done" set (flashed while in the route, skipped, passed).
// Stops still in my view that I had already flashed are "waypoints": the group keeps the same path, they are drawn
// greyed and listed as "Déjà flashé".
//
// The map layers are declared through VaderMap.registerOverlay(): they live in the style object, so they survive
// Plan / Sombre / Satellite switches, 3D and filter changes. Construct before VaderMap.init(), then call attach().
//
// ---------------------------------------------------------------------------------------------- API (navigation.js)
//   planner.store                         RouteStore: active route JSON (store.route), edits, polling.
//   planner.viewStops()                   -> [{id, invader, waypoint}] my view, in order (waypoint = already
//                                            flashed by me before it entered the route).
//   planner.result                        -> {coordinates: [[lng, lat]...], distance_km, duration_s,
//                                            legs: Map(invader id -> {distance_km, duration_s}), ids: [...], fromMe}
//                                            | null. The line of my view (ids = invaders in line order).
//   planner.recompute({fromMe, silent})   -> Promise<result | null>. Recomputes my view's line in the SAME order
//                                            (never re-optimised). fromMe: start from my position (default: the
//                                            "Partir de ma position" chip; forced while `navigating`). silent: no
//                                            error toast. Stale answers are dropped (resolves null).
//   planner.setLineOverride(coords|null)  draws these [lng, lat] coordinates instead of result.coordinates
//                                            (the trimmed line while navigating); null = back to the full line.
//   planner.markDone(id, kind)            -> Promise. Personal progress: kind 'skipped' (Passer) | 'passed'.
//   planner.onChange(cb)                  cb(planner) after any change (route, view, result, tray). -> unsubscribe
//   planner.onStartRequest(cb)            cb(planner) when "Démarrer" is pressed. -> unsubscribe
//   planner.navigating                    boolean, set by the navigation: forces "from my position", hides
//                                            "Démarrer", makes the auto recompute silent.
//   planner.fit()                         fits the camera on the line.
import { confirmationModal, fieldError, toast } from '../ui/modals.js';
import { escapeHtml, formatInvaderName } from '../utils.js';
import { ICON_SIZE } from './config.js';
import { STOP_IMAGE_PREFIX, STOP_WAYPOINT_TAG } from './styles.js';
import { ROUTE_MAX_STOPS, RouteStore } from './routestore.js';

export { ROUTE_MAX_STOPS };
const FROM_ME_KEY = 'vadermap.routeFromMe';
const LINES_KEY = 'vadermap.routeLines';   // tokens of the routes that already have a line (auto recompute)
const AUTO_DELAY_MS = 700;
const LINE_SOURCE = 'route';
const STOPS_SOURCE = 'route-stops';
export const ROUTE_LAYERS = {
    casing: 'route-casing', line: 'route-line', ring: 'route-stop-ring', badge: 'route-stop-badge',
};
export const MODES = { pedestrian: 'À pied', bicycle: 'À vélo' };
/** Neon violet of --vm-primary and its darker casing (the map canvas cannot read CSS variables). */
const LINE_COLOR = '#7c59fa';
const CASING_COLOR = '#2f1a94';
const RING_COLOR = '#a58cff';
const WAYPOINT_COLOR = '#8a93a6';
const EMPTY = { type: 'FeatureCollection', features: [] };
const PHONE_MQ = '(max-width: 640px)';

const svg = (body, size = 18, sw = 2.2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICONS = {
    add: svg('<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8 18h6a3.5 3.5 0 0 0 0-7h-4a3.5 3.5 0 0 1 0-7h6"/>'),
    remove: svg('<path d="M5 12h14"/>', 18, 2.4),
    up: svg('<path d="M6 14l6-6 6 6"/>', 18, 2.4),
    down: svg('<path d="M6 10l6 6 6-6"/>', 18, 2.4),
    me: svg('<circle cx="12" cy="12" r="3.5"/><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4"/>', 16),
    check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 14, 2.6),
    share: svg('<path d="M12 15V4M8 8l4-4 4 4"/><path d="M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7"/>'),
    rename: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
    trash: svg('<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13"/>'),
    leave: svg('<path d="M14 4h5v16h-5"/><path d="M10 8l-4 4 4 4M6 12h10"/>'),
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

function iconButton(cls, icon, label, onClick) {
    const b = el('button', `vm-btn vm-btn-ghost vm-btn-icon vm-tray-btn ${cls}`);
    b.type = 'button';
    b.innerHTML = icon;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', onClick);
    return b;
}

const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

export class RoutePlanner {
    /** @param {import('./vadermap.js').VaderMap} vaderMap */
    constructor(vaderMap) {
        this.vm = vaderMap;
        this.store = new RouteStore();
        this.fromMe = false;      // "Partir de ma position" (personal, only effective once a fix exists)
        this.navigating = false;  // set by the live navigation
        this.result = null;
        this.loading = false;
        this.open = false;
        this.collapsed = false;
        this.menuOpen = false;
        this._resultSig = null;   // inputs the result was computed for
        this._rev = 0;            // bumped on every geometry request: stale answers are dropped
        this._autoTimer = null;
        this._override = null;
        this._token = null;       // token the current result / map data belong to
        this._creating = null;    // pending creation of a route (popup clicks in a row)
        this._lineData = EMPTY;
        this._stopsData = EMPTY;
        this._listeners = new Set();
        this._startListeners = new Set();
        try { this.fromMe = localStorage.getItem(FROM_ME_KEY) === '1'; } catch { /* default */ }

        vaderMap.registerOverlay({
            sources: () => ({
                [LINE_SOURCE]: { type: 'geojson', data: this._lineData },
                [STOPS_SOURCE]: { type: 'geojson', data: this._stopsData },
            }),
            layers: slot => this._layers(slot),
        });
        vaderMap.popupActions.push(invader => this._popupAction(invader));
        this.store.onChange((route, { reason }) => this._onRoute(route, reason));
    }

    // ------------------------------------------------------------------------------------------ map layers

    _layers(slot) {
        const upright = { 'icon-pitch-alignment': 'viewport', 'icon-rotation-alignment': 'viewport' };
        const width = (a, b) => ['interpolate', ['linear'], ['zoom'], 10, a, 16, b, 19, b * 1.5];
        const waypoint = (a, b) => ['case', ['get', 'waypoint'], a, b];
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
                    'circle-color': waypoint(WAYPOINT_COLOR, LINE_COLOR),
                    'circle-opacity': waypoint(0.1, 0.14),
                    'circle-stroke-color': waypoint(WAYPOINT_COLOR, RING_COLOR),
                    'circle-stroke-width': waypoint(2, 2.5),
                    'circle-stroke-opacity': waypoint(0.8, 0.95),
                    'circle-pitch-alignment': 'viewport',
                },
            }];
        }
        if (slot === 'top') {
            return [{
                id: ROUTE_LAYERS.badge, type: 'symbol', source: STOPS_SOURCE,
                layout: {
                    'icon-image': ['concat', STOP_IMAGE_PREFIX, waypoint(STOP_WAYPOINT_TAG, ''), ['to-string', ['get', 'n']]],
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
        const coords = this._override ?? this.result?.coordinates;
        this._lineData = coords?.length > 1
            ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } }
            : EMPTY;
        const features = this.viewStops().map((s, i) => ({
            type: 'Feature', properties: { id: s.id, n: i + 1, waypoint: s.waypoint },
            geometry: { type: 'Point', coordinates: [s.invader.lng, s.invader.lat] },
        }));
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

    onStartRequest(callback) {
        this._startListeners.add(callback);
        return () => this._startListeners.delete(callback);
    }

    _emit() {
        for (const cb of [...this._listeners]) {
            try { cb(this); } catch (err) { console.error(err); }
        }
    }

    get route() { return this.store.route; }

    /** Number of invaders in my view (the controls' badge). */
    get count() { return this.viewStops().length; }

    /** In the shared stops of the active route (whatever my progress). */
    has(id) { return Boolean(this.route?.stops.some(s => s.invader_id === id)); }

    _doneSet() { return new Set((this.route?.done ?? []).map(d => d.invader_id)); }

    /** My view, in order: [{id, invader, waypoint}]. */
    viewStops() {
        const route = this.route;
        if (!route) return [];
        const done = this._doneSet();
        const out = [];
        for (const { invader_id: id } of route.stops) {
            if (done.has(id)) continue;
            const invader = this.vm.getInvaderByDbId(id);
            if (invader) out.push({ id, invader, waypoint: this.vm.hasInvader(invader) });
        }
        return out;
    }

    _hasPosition() { return this.vm.getUserPosition() !== null; }

    _useMe(fromMe = this.fromMe) { return (this.navigating || fromMe) && this._hasPosition(); }

    _members() { return this.route?.members ?? []; }

    _shared() { return this._members().length > 1; }

    _points(useMe) {
        const points = [];
        if (useMe) {
            const p = this.vm.getUserPosition();
            points.push({ kind: 'me', lat: p.lat, lng: p.lng });
        }
        for (const s of this.viewStops()) points.push({ kind: 'invader', id: s.id, lat: s.invader.lat, lng: s.invader.lng });
        return points;
    }

    _sig(useMe, ids = this.viewStops().map(s => s.id)) {
        return [this.route?.token, this.route?.mode, useMe ? 'me' : '-', ...ids].join('|');
    }

    _hasLine(token = this.route?.token) {
        if (!token) return false;
        try { return JSON.parse(localStorage.getItem(LINES_KEY) ?? '[]').includes(token); } catch { return false; }
    }

    _rememberLine(token) {
        try {
            const list = JSON.parse(localStorage.getItem(LINES_KEY) ?? '[]').filter(t => t !== token);
            list.unshift(token);
            localStorage.setItem(LINES_KEY, JSON.stringify(list.slice(0, 30)));
        } catch { /* not remembered: "Calculer" again next time */ }
    }

    /** The active route changed (opened, edited, polled, cleared). */
    _onRoute(route, reason) {
        const token = route?.token ?? null;
        if (token !== this._token) {
            this._token = token;
            this._rev++;
            this.loading = false;
            this.result = null;
            this._resultSig = null;
            this._override = null;
            if (token) this.menuOpen = false; // cleared (deleted, left, closed): "Mes itinéraires" stays open
        }
        if (!route && reason === 'clear') clearTimeout(this._autoTimer);
        this._viewChanged();
    }

    /** Anything my view depends on may have changed: redraw, and recompute the line when it exists. */
    _viewChanged() {
        const useMe = this._useMe();
        const points = this._points(useMe).length;
        if (points < 2 && this.result) {
            this._rev++;
            this.loading = false;
            this.result = null;
            this._resultSig = null;
        }
        this._publishMapData();
        this._render();
        this._syncPopupButtons();
        this._emit();
        this._scheduleAuto();
    }

    _scheduleAuto() {
        clearTimeout(this._autoTimer);
        if (!this._hasLine() || this._points(this._useMe()).length < 2) return;
        if (this._sig(this._useMe()) === this._resultSig) return;
        this._autoTimer = setTimeout(() => {
            if (this._sig(this._useMe()) !== this._resultSig) this.recompute({ silent: this.navigating });
        }, AUTO_DELAY_MS);
    }

    setOpen(open) {
        this.open = Boolean(open);
        if (!this.open) this.menuOpen = false;
        if (this.tray) this.tray.hidden = !this.open;
        this._render();
        this._emit();
    }

    /** Draws these [lng, lat] coordinates instead of the computed line (null: back to the full line). */
    setLineOverride(coords) {
        this._override = coords?.length > 1 ? coords : null;
        this._publishMapData();
    }

    /** Personal progress on a stop of the active route: 'skipped' | 'passed'. */
    markDone(id, kind) {
        return this.store.markDone(id, kind);
    }

    // ------------------------------------------------------------------------------------------ opening

    /** Opens (joins) a route by token and shows the tray. */
    async openRoute(token, { collapsed = false } = {}) {
        try {
            await this.store.open(token);
        } catch (err) {
            toast(err.message, { variant: 'error' });
            return false;
        }
        this.collapsed = collapsed;
        this.setOpen(true);
        return true;
    }

    /** Reopens the route that was active on this device (tray collapsed on phones). */
    async restore() {
        const token = this.store.savedToken();
        if (!token) return false;
        try {
            await this.store.open(token);
        } catch (err) {
            if (err.status === 404) toast('Cet itinéraire a été supprimé.', { variant: 'error' });
            return false;
        }
        this.collapsed = window.matchMedia(PHONE_MQ).matches;
        this.setOpen(true);
        return true;
    }

    // ------------------------------------------------------------------------------------------ edits

    async _run(action) {
        try {
            return await action();
        } catch (err) {
            toast(err.message, { variant: 'error' });
            return null;
        }
    }

    /**
     * Adds an invader: to the active route, or to a new one (which becomes active).
     * Desktop: the tray opens on the list. Phones: the tray is left as it is (closed, or folded while a popup is
     * open) so several invaders can be added in a row from their popups; a toast confirms each add.
     */
    async add(id) {
        if (this._creating) await this._creating.catch(() => null);
        if (this.has(id)) return true;
        const quiet = window.matchMedia(PHONE_MQ).matches;
        if (!quiet) {
            this.collapsed = false;
            this.menuOpen = false;
        }
        if (!this.route) {
            this._creating = this.store.create({ invaderIds: [id] });
            const ok = await this._run(() => this._creating);
            this._creating = null;
            if (ok && quiet) this._addedToast(true);
            else if (ok) this.setOpen(true);
            this.vm.nudgePopup();
            return Boolean(ok);
        }
        if (this.route.stops.length >= ROUTE_MAX_STOPS) {
            toast(`Un itinéraire est limité à ${ROUTE_MAX_STOPS} invaders.`, { variant: 'error' });
            if (!quiet) this.setOpen(true);
            return false;
        }
        if (!quiet) {
            this.setOpen(true);
            this.vm.nudgePopup();
        }
        const ok = await this._run(() => this.store.addStop(id));
        if (ok && quiet) this._addedToast(false);
        return Boolean(ok);
    }

    /** Phones: "Ajouté à « name » · 3 invaders" (replaces the previous one, so adds in a row do not pile up). */
    _addedToast(created) {
        if (!this.route) return;
        this._toast?.remove();
        const what = created ? `Itinéraire « ${this.route.name} » créé` : `Ajouté à « ${this.route.name} »`;
        this._toast = toast(`${what} · ${plural(this.count, 'invader')}`, { variant: 'success', timeout: 2500 });
    }

    /** Removes a stop for everyone. */
    remove(id) {
        return this._run(() => this.store.removeStop(id));
    }

    toggle(id) {
        return this.has(id) ? this.remove(id) : this.add(id);
    }

    /** Moves a stop of my view one step up / down (shared order). */
    move(id, delta) {
        const view = this.viewStops().map(s => s.id);
        const i = view.indexOf(id), j = i + delta;
        if (i < 0 || j < 0 || j >= view.length) return null;
        const other = view[j];
        const order = this.route.stops.map(s => s.invader_id);
        const a = order.indexOf(id), b = order.indexOf(other);
        [order[a], order[b]] = [order[b], order[a]];
        return this._run(() => this.store.reorder(order));
    }

    setMode(mode) {
        if (!this.route || this.route.mode === mode || !MODES[mode]) return null;
        return this._run(() => this.store.setMode(mode));
    }

    _toggleMe() {
        this.fromMe = !this.fromMe;
        try { localStorage.setItem(FROM_ME_KEY, this.fromMe ? '1' : '0'); } catch { /* not remembered */ }
        this._viewChanged();
    }

    // ------------------------------------------------------------------------------------------ popup action

    _popupAction(invader) {
        // phones: fold the list while a popup is open, so both fit between the top bar and the bottom bars
        // (also an empty route: it stays folded once the first invader is added from the popup)
        if (this.open && !this.collapsed && window.matchMedia(PHONE_MQ).matches) {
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
        btn.addEventListener('click', () => this.toggle(invader.id)); // the popup stays (button flips to "Retirer")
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
            rename: $('route-rename'), name: $('route-name'), count: $('route-count'), collapse: $('route-collapse'),
            menuBtn: $('route-menu-btn'), close: $('route-close'), meta: $('route-meta'), summary: $('route-summary'),
            distance: $('route-distance'), duration: $('route-duration'), members: $('route-members'),
            menu: $('route-menu'), menuList: $('route-menu-list'), menuStatus: $('route-menu-status'),
            newRoute: $('route-new'), closeRoute: $('route-forget'),
            body: $('route-body'), hint: $('route-hint'), list: $('route-list'), options: $('route-options'),
            modes: [...this.tray.querySelectorAll('[data-route-mode]')], me: $('route-from-me'), note: $('route-note'),
            actions: $('route-actions'), optimize: $('route-optimize'), compute: $('route-compute'), start: $('route-start'),
        };
        const d = this.$;
        d.close.addEventListener('click', () => this.setOpen(false));
        d.collapse.addEventListener('click', () => {
            this.collapsed = !this.collapsed;
            this.menuOpen = false;
            this._render();
        });
        d.rename.addEventListener('click', () => { if (this.route) this._renameDialog(this.route.token, this.route.name); });
        d.menuBtn.addEventListener('click', () => this._setMenu(!this.menuOpen));
        d.newRoute.addEventListener('click', () => this._newRoute());
        d.closeRoute.addEventListener('click', () => {
            this.store.clear();
            this._setMenu(false);
        });
        for (const b of d.modes) b.addEventListener('click', () => this.setMode(b.dataset.routeMode));
        d.me.addEventListener('click', () => this._toggleMe());
        d.optimize.addEventListener('click', () => this.optimizeOrder());
        d.compute.addEventListener('click', () => this.compute());
        d.start.addEventListener('click', () => {
            for (const cb of [...this._startListeners]) {
                try { cb(this); } catch (err) { console.error(err); }
            }
        });
        this.tray.addEventListener('keydown', e => {
            if (e.key !== 'Escape') return;
            if (this.menuOpen) this._setMenu(false); else this.setOpen(false);
            e.stopPropagation();
        });
        this.vm.onPositionChange(() => this._syncMe());
        this.vm.onDataChange(() => {
            this._viewChanged();   // invaders reloaded: labels, waypoints (claimed), deleted ones
            this.store.poll();     // a claim adds a "done" row on the server
        });
        this._hadPosition = this._hasPosition();
        this.tray.hidden = !this.open;
        this._render();
    }

    _syncMe() {
        const has = this._hasPosition();
        if (has === this._hadPosition) return;
        this._hadPosition = has;
        this._viewChanged();
    }

    _render() {
        const d = this.$;
        if (!d) return;
        const route = this.route;
        const view = this.viewStops();
        const n = view.length;
        const useMe = this._useMe();
        const points = n + (useMe ? 1 : 0);
        const hasPosition = this._hasPosition();
        const collapsed = this.collapsed && n > 0 && !this.menuOpen;

        this.tray.classList.toggle('is-collapsed', collapsed);
        this.tray.classList.toggle('is-empty', n === 0);
        this.tray.classList.toggle('is-loading', this.loading);
        this.tray.classList.toggle('has-result', Boolean(this.result));
        this.tray.classList.toggle('has-route', Boolean(route));
        this.tray.classList.toggle('is-menu', this.menuOpen);

        d.name.textContent = route?.name ?? 'Itinéraire';
        d.rename.disabled = !route;
        d.rename.title = route ? "Renommer l'itinéraire" : '';
        d.count.hidden = !route;
        d.count.textContent = String(n);
        d.count.title = `${plural(n, 'invader')} à faire`;
        d.collapse.hidden = n === 0 || this.menuOpen;
        d.collapse.setAttribute('aria-expanded', String(!collapsed));
        d.collapse.setAttribute('aria-label', collapsed ? 'Déplier la liste' : 'Réduire la liste');
        d.collapse.title = d.collapse.getAttribute('aria-label');
        d.menuBtn.setAttribute('aria-expanded', String(this.menuOpen));

        // meta line: totals + members
        const r = this.result;
        d.summary.hidden = !r;
        if (r) {
            d.distance.textContent = formatKm(r.distance_km);
            d.duration.textContent = formatDuration(r.duration_s);
        }
        this._renderMembers();
        d.meta.hidden = this.menuOpen || (d.summary.hidden && d.members.hidden);

        // body
        d.menu.hidden = !this.menuOpen;
        d.body.hidden = this.menuOpen;
        d.actions.hidden = this.menuOpen || !route;
        d.hint.hidden = n > 0;
        d.hint.textContent = !route
            ? 'Ajoutez des invaders depuis leur popup pour créer un itinéraire.'
            : route.stops.length && !n ? 'Tous les invaders de cet itinéraire sont faits. Bravo !'
                : 'Ajoutez des invaders depuis leur popup.';
        d.list.hidden = n === 0;
        d.options.hidden = !route;
        for (const b of d.modes) b.setAttribute('aria-checked', String(route?.mode === b.dataset.routeMode));
        d.me.hidden = !hasPosition;
        d.me.setAttribute('aria-pressed', String(this.fromMe || this.navigating));
        d.me.disabled = this.navigating;
        d.note.hidden = points < 3;

        d.optimize.disabled = points < 3 || this.loading || this.navigating;
        d.compute.hidden = Boolean(r);
        d.compute.disabled = points < 2 || this.loading;
        d.compute.querySelector('.vm-route-compute-label').textContent = this.loading ? 'Calcul…' : 'Calculer';
        d.start.hidden = !(r && hasPosition && !this.navigating && n > 0);

        d.list.replaceChildren(...this._rows(view, useMe));
    }

    _renderMembers() {
        const d = this.$;
        const me = this.vm.currentUser?.id;
        const others = this._members().filter(m => m.id !== me);
        d.members.hidden = !this._shared();
        if (d.members.hidden) { d.members.replaceChildren(); return; }
        const names = others.map(m => m.name);
        const label = `Partagé avec ${names.join(', ')}`;
        d.members.title = label;
        d.members.setAttribute('aria-label', label);
        const chips = others.slice(0, 3).map(m => el('span', 'vm-tray-member', (m.name || '?').slice(0, 1).toUpperCase()));
        if (others.length > 3) chips.push(el('span', 'vm-tray-member is-more', `+${others.length - 3}`));
        d.members.replaceChildren(...chips);
    }

    _rows(view, useMe) {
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
        const removeTitle = this._shared() ? 'Retirer pour tout le monde' : 'Retirer';
        view.forEach(({ id, invader, waypoint }, i) => {
            const label = formatInvaderName(invader);
            const li = el('li', `vm-tray-stop${waypoint ? ' is-waypoint' : ''}`);
            li.dataset.invaderId = String(id);
            const badge = el('span', `vm-stop-badge vm-display${waypoint ? ' is-waypoint' : ''}`, String(i + 1));
            const text = el('span', 'vm-tray-stop-text');
            text.append(el('span', 'vm-tray-stop-name vm-mono', label));
            const subs = waypoint ? ['Déjà flashé'] : [];
            const leg = this.result?.legs.get(id);
            if (leg) subs.push(formatLeg(leg.distance_km), formatDuration(leg.duration_s));
            if (subs.length) text.append(el('span', 'vm-tray-stop-sub', subs.join(' · ')));
            const up = iconButton('is-up', ICONS.up, `Monter : ${label}`, () => this._moveFocus(id, -1, 'is-up'));
            up.disabled = i === 0;
            const down = iconButton('is-down', ICONS.down, `Descendre : ${label}`, () => this._moveFocus(id, 1, 'is-down'));
            down.disabled = i === view.length - 1;
            const rm = iconButton('is-remove', ICONS.remove, `${removeTitle} : ${label}`, () => this.remove(id));
            li.append(badge, text, up, down, rm);
            rows.push(li);
        });
        return rows;
    }

    async _moveFocus(id, delta, cls) {
        const pending = this.move(id, delta); // optimistic: the list is already re-rendered
        const row = this.$.list.querySelector(`[data-invader-id="${id}"]`);
        const btn = row?.querySelector(`.${cls}:not(:disabled)`) ?? row?.querySelector('.is-remove');
        btn?.focus();
        await pending;
    }

    // ------------------------------------------------------------------------------------------ "Mes itinéraires"

    async _setMenu(open) {
        this.menuOpen = Boolean(open);
        this._render();
        if (this.menuOpen) await this._loadMenu();
    }

    async _loadMenu() {
        const d = this.$;
        d.menuStatus.hidden = false;
        d.menuStatus.textContent = 'Chargement…';
        d.closeRoute.hidden = !this.route;
        let routes;
        try {
            routes = await this.store.list();
        } catch (err) {
            d.menuStatus.textContent = err.message;
            return;
        }
        if (!this.menuOpen) return;
        d.menuStatus.hidden = routes.length > 0;
        d.menuStatus.textContent = 'Aucun itinéraire pour l’instant.';
        d.menuList.replaceChildren(...routes.map(r => this._menuRow(r)));
    }

    _menuRow(r) {
        const active = r.token === this.route?.token;
        const li = el('li', `vm-tray-route${active ? ' is-active' : ''}`);
        li.dataset.token = r.token;
        const open = el('button', 'vm-tray-route-open vm-focusable');
        open.type = 'button';
        if (active) open.setAttribute('aria-current', 'true');
        const name = el('span', 'vm-tray-route-name', r.name);
        const bits = [plural(r.stops, 'invader')];
        if (r.remaining !== r.stops) bits.push(`${r.remaining} à faire`);
        bits.push(MODES[r.mode] ?? MODES.pedestrian);
        if (r.members > 1) bits.push(r.is_owner ? `partagé (${r.members})` : `de ${r.owner ?? '?'}`);
        const sub = el('span', 'vm-tray-route-sub', bits.join(' · '));
        open.append(name, sub);
        if (active) {
            const check = el('span', 'vm-tray-route-check');
            check.innerHTML = ICONS.check;
            open.prepend(check);
        }
        open.addEventListener('click', async () => {
            if (!active && !(await this.openRoute(r.token))) return;
            this._setMenu(false);
        });
        li.append(
            open,
            iconButton('is-share', ICONS.share, `Partager : ${r.name}`, () => this.share(r.token, r.name)),
            iconButton('is-rename', ICONS.rename, `Renommer : ${r.name}`, () => this._renameDialog(r.token, r.name)),
            r.is_owner
                ? iconButton('is-delete', ICONS.trash, `Supprimer : ${r.name}`, () => this._deleteDialog(r, true))
                : iconButton('is-leave', ICONS.leave, `Quitter : ${r.name}`, () => this._deleteDialog(r, false)),
        );
        return li;
    }

    async _newRoute() {
        const ok = await this._run(() => this.store.create({}));
        if (!ok) return;
        this.collapsed = false;
        this._setMenu(false);
    }

    /** Shares the link of a route: the system share sheet, else the clipboard. */
    async share(token = this.route?.token, name = this.route?.name) {
        if (!token) return;
        const url = `${location.origin}/map?route=${encodeURIComponent(token)}`;
        if (navigator.share) {
            try {
                await navigator.share({ title: name, text: `Itinéraire VaderMap « ${name} »`, url });
                return;
            } catch (err) {
                if (err?.name === 'AbortError') return;
            }
        }
        try {
            await navigator.clipboard.writeText(url);
            toast('Lien copié', { variant: 'success' });
        } catch {
            toast(`Lien : ${url}`, { timeout: 8000 });
        }
    }

    async _renameDialog(token, current) {
        const body = el('div', 'vm-route-rename');
        body.innerHTML = '<label class="vm-label" for="route-name-input">Nom de l\'itinéraire</label>'
            + '<input id="route-name-input" class="vm-input" type="text" maxlength="60" autocomplete="off" enterkeyhint="done">';
        const input = body.querySelector('input');
        input.value = current ?? '';
        queueMicrotask(() => { input.focus(); input.select(); });
        const res = await confirmationModal("Renommer l'itinéraire", body, ['route-name-input'], {
            width: '420px',
            validate: v => {
                const name = (v['route-name-input'] ?? '').trim();
                if (name.length >= 1 && name.length <= 60) return true;
                fieldError(input, 'Le nom doit faire entre 1 et 60 caractères.');
                return false;
            },
        });
        if (!res) return;
        const name = res['route-name-input'].trim();
        if (name === current) return;
        if (await this._run(() => this.store.renameRoute(token, name)) && this.menuOpen) this._loadMenu();
    }

    async _deleteDialog(r, owner) {
        const body = el('p', 'vm-route-confirm');
        body.textContent = owner
            ? `« ${r.name} » sera supprimé pour ${r.members > 1 ? 'tous ses membres' : 'de vos itinéraires'}.`
            : `« ${r.name} » ne sera plus dans vos itinéraires. Vous pourrez le rejoindre avec son lien.`;
        const title = owner ? "Supprimer l'itinéraire ?" : "Quitter l'itinéraire ?";
        const ok = await confirmationModal(escapeHtml(title), body, [], { width: '420px', danger: owner });
        if (!ok) return;
        if (await this._run(() => this.store.deleteOrLeave(r.token)) && this.menuOpen) this._loadMenu();
    }

    // ------------------------------------------------------------------------------------------ itinerary

    async _post(points, optimize) {
        let data = null;
        let response;
        try {
            response = await fetch('/api/route', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    points: points.map(p => [p.lat, p.lng]), optimize, mode: this.route?.mode ?? 'pedestrian',
                }),
            });
        } catch {
            throw new Error('Connexion impossible : vérifiez votre réseau.');
        }
        try { data = await response.json(); } catch { data = null; }
        if (!response.ok || !data || data.error || !data.geometry) {
            throw new Error(data?.error || 'Itinéraire indisponible pour le moment.');
        }
        return data;
    }

    _setResult(data, ordered, useMe, sig) {
        const legs = new Map();
        ordered.forEach((p, j) => { if (j > 0 && p.kind === 'invader' && data.legs?.[j - 1]) legs.set(p.id, data.legs[j - 1]); });
        this.result = {
            coordinates: data.geometry.coordinates, distance_km: data.distance_km, duration_s: data.duration_s, legs,
            ids: ordered.filter(p => p.kind === 'invader').map(p => p.id), fromMe: useMe,
        };
        this._resultSig = sig;
        this._rememberLine(this.route.token);
    }

    /** Recomputes the line of my view, in the same order. See the API at the top of the file. */
    async recompute({ fromMe, silent = false } = {}) {
        clearTimeout(this._autoTimer);
        if (!this.route) return null;
        const useMe = this._useMe(fromMe ?? this.fromMe);
        const points = this._points(useMe);
        const sig = this._sig(useMe);
        if (points.length < 2) return null;
        const rev = ++this._rev;
        this.loading = true;
        this._render();
        let data;
        try {
            data = await this._post(points, false);
        } catch (err) {
            if (rev !== this._rev) return null;
            this.loading = false;
            this._render();
            if (!silent) toast(err.message, { variant: 'error' });
            return null;
        }
        if (rev !== this._rev) return null; // superseded by a newer request
        this.loading = false;
        if (this._sig(useMe) !== sig) { // my view changed meanwhile: the debounced recompute follows
            this._render();
            this._scheduleAuto();
            return null;
        }
        this._setResult(data, points, useMe, sig);
        this._publishMapData();
        this._render();
        this._emit();
        return this.result;
    }

    /** "Calculer": first line of the route (then it follows every change by itself). */
    async compute() {
        const result = await this.recompute();
        if (!result) return;
        if (window.matchMedia(PHONE_MQ).matches) this.collapsed = true;
        this.vm.closePopup();
        this._render();
        this._emit();
        requestAnimationFrame(() => this.fit());
    }

    /** "Optimiser l'ordre": one-shot optimisation of my view (first and last fixed), shared as the new order. */
    async optimizeOrder() {
        if (!this.route || this.loading) return;
        const useMe = this._useMe();
        const points = this._points(useMe);
        if (points.length < 3) return;
        const sig = this._sig(useMe);
        const hadLine = Boolean(this.result);
        const rev = ++this._rev;
        clearTimeout(this._autoTimer);
        this.loading = true;
        this._render();
        let data;
        try {
            data = await this._post(points, true);
        } catch (err) {
            if (rev === this._rev) {
                this.loading = false;
                this._render();
                toast(err.message, { variant: 'error' });
            }
            return;
        }
        if (rev !== this._rev) return;
        this.loading = false;
        if (this._sig(useMe) !== sig) {
            this._render(); // the view changed meanwhile: drop this optimisation
            this._scheduleAuto();
            return;
        }
        const ordered = data.order.map(i => points[i]).filter(Boolean);
        const ids = ordered.filter(p => p.kind === 'invader').map(p => p.id);
        this._setResult(data, ordered, useMe, this._sig(useMe, ids));
        await this._run(() => this.store.reorder(ids)); // re-renders through the store (optimistic)
        this._publishMapData();
        this._render();
        this._emit();
        if (!hadLine) requestAnimationFrame(() => this.fit());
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
