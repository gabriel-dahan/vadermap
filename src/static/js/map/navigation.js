// Live navigation along the active route (walk / bike): "Démarrer" in the route tray starts it, "Arrêter" in the banner
// stops it. Built on the RoutePlanner API (routing.js) and the VaderMap position events; no turn-by-turn.
//
//  - Camera "GPS style": centred on me, in the lower third of the free map area, slight pitch, bearing = GPS course
//    while moving (compass when stopped). A manual drag / zoom / rotation detaches it ("Recentrer" re-attaches).
//  - The line starts at my position snapped on it (the travelled part disappears).
//  - Off the line for a few seconds (40 m walking / 60 m cycling) -> silent recompute from my position, same order.
//  - Banner: next invader of my view, distance to it along the line, remaining distance and time.
//  - Within 30 m of the next invader: vibration + bottom card ("Marquer" / "Passer"). Waypoints (already flashed by me)
//    are passed silently.
//  - Screen Wake Lock while navigating; iOS "Shake to Undo" mitigation (the search field loses its undo history).
//  - State in localStorage (`vadermap.nav` = {token, active}): after a reload with the same route, "Reprendre le suivi"
//    is offered (compass permission and wake lock need a user gesture).
import { toast } from '../ui/modals.js';
import { formatInvaderName } from '../utils.js';
import { iconUrl } from '../invader/icons.js';
import { PITCH_3D } from './config.js';
import { HeadingSource, angleDelta } from './heading.js';
import { formatDuration, formatKm } from './routing.js';

const STATE_KEY = 'vadermap.nav';
const EARTH_RADIUS = 6371000;
const RAD = Math.PI / 180;

/** Thresholds (metres, ms, m/s). */
export const NAV = {
    arrive: 30,             // card for the next invader / waypoint passed
    leave: 60,              // the card goes away beyond this distance
    offRoute: { pedestrian: 40, bicycle: 60 },
    offRouteDelay: 5000,    // off the line for that long...
    rerouteEvery: 15000,    // ...recompute at most that often
    maxAccuracy: 50,        // fixes less precise than this never reroute nor pass a waypoint
    snapWindow: 500,        // the snap first looks this far ahead of the last snapped point
    courseSpeed: 1.5,       // GPS course used above this speed, compass below
    zoom: { pedestrian: 17.5, bicycle: 16.5 },
    pitch: 45,
    cameraThrottle: 250,
    watchdog: 1500,         // a camera moved by something else (fit of the route, popup...) comes back that often
    bearingJitter: 3,       // degrees: smaller compass changes do not move the camera
};
const PHONE_MQ = '(max-width: 640px)';

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeOut = t => 1 - (1 - t) * (1 - t);

function haversine(lat1, lng1, lat2, lng2) {
    const dφ = (lat2 - lat1) * RAD, dλ = (lng2 - lng1) * RAD;
    const a = Math.sin(dφ / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dλ / 2) ** 2;
    return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Initial bearing from 1 to 2 (degrees, 0-360). */
function bearingBetween(lat1, lng1, lat2, lng2) {
    const φ1 = lat1 * RAD, φ2 = lat2 * RAD, dλ = (lng2 - lng1) * RAD;
    const y = Math.sin(dλ) * Math.cos(φ2);
    const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
    return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** "120 m" (10 m steps) under a kilometre, else "1,2 km". */
export function formatDistance(m) {
    return m < 995 ? `${Math.max(0, Math.round(m / 10) * 10)} m` : formatKm(m / 1000);
}

/**
 * Polyline in a local metric projection (equirectangular around its first point: fine at city scale), with the
 * cumulative length at each vertex. snap() finds the nearest point of a segment range.
 */
class Polyline {
    constructor(coords) {
        this.coords = coords;
        const lat0 = coords[0][1];
        this.kx = Math.cos(lat0 * RAD) * EARTH_RADIUS * RAD;
        this.ky = EARTH_RADIUS * RAD;
        this.pts = coords.map(([lng, lat]) => [lng * this.kx, lat * this.ky]);
        this.cum = [0];
        for (let i = 1; i < this.pts.length; i++) {
            const [ax, ay] = this.pts[i - 1], [bx, by] = this.pts[i];
            this.cum.push(this.cum[i - 1] + Math.hypot(bx - ax, by - ay));
        }
        this.length = this.cum[this.cum.length - 1];
    }

    get segments() { return this.pts.length - 1; }

    /** Nearest point on segments [from, to]: {i, t, dist (m), along (m)}. */
    snap(lat, lng, from = 0, to = this.segments - 1) {
        const px = lng * this.kx, py = lat * this.ky;
        let best = null;
        for (let i = Math.max(0, from); i <= Math.min(to, this.segments - 1); i++) {
            const [ax, ay] = this.pts[i], [bx, by] = this.pts[i + 1];
            const dx = bx - ax, dy = by - ay;
            const len2 = dx * dx + dy * dy;
            const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
            const dist = Math.hypot(ax + t * dx - px, ay + t * dy - py);
            if (!best || dist < best.dist) best = { i, t, dist };
        }
        if (best) best.along = this.cum[best.i] + best.t * (this.cum[best.i + 1] - this.cum[best.i]);
        return best;
    }

    /** Last segment index whose start is within `ahead` metres after `along`. */
    indexAhead(fromIndex, along, ahead) {
        let i = fromIndex;
        while (i < this.segments - 1 && this.cum[i + 1] <= along + ahead) i++;
        return i;
    }

    /** The line from a snapped point to the end ([lng, lat]...). */
    rest({ i, t }) {
        const [ax, ay] = this.coords[i], [bx, by] = this.coords[i + 1];
        return [[ax + (bx - ax) * t, ay + (by - ay) * t], ...this.coords.slice(i + 1)];
    }
}

export class RouteNavigator {
    /**
     * @param {import('./vadermap.js').VaderMap} vaderMap
     * @param {import('./routing.js').RoutePlanner} planner
     * @param {{search?: () => any, controls?: () => any}} extras getters of the MapSearch / MapControls (built later)
     */
    constructor(vaderMap, planner, { search = () => null, controls = () => null } = {}) {
        this.vm = vaderMap;
        this.planner = planner;
        this._search = search;
        this._controls = controls;
        this.active = false;
        this.detached = false;
        this.token = null;
        this._ready = false;      // saved state reconciled only once the last route had a chance to reopen
        this._pos = null;         // last fix {lat, lng, accuracy, heading, speed}
        this._prevFix = null;     // for a course when the device gives no speed / heading
        this._course = null;      // last GPS course (degrees)
        this._moving = false;
        this._result = null;      // planner.result the line below was built from
        this._line = null;        // Polyline of the result
        this._stopAlong = new Map(); // invader id -> metres along the line
        this._snap = null;        // last snap {i, t, dist, along}
        this._offSince = null;
        this._lastReroute = 0;
        this._lastCamera = 0;
        this._cameraTimer = null;
        this._watchdog = null;
        this._pointers = new Set(); // fingers / mouse buttons down on the map: the camera waits (see _follow)
        this._card = null;        // id of the invader shown in the card
        this._closed = new Set(); // cards closed with ×: back only after going > NAV.leave away
        this._pending = new Set(); // ids being marked / skipped / passed (no card, no second request)
        this._nextId = null;
        this._lock = null;
        this._images = new Map();
        this.heading = new HeadingSource(() => this._onHeading());
    }

    // ------------------------------------------------------------------------------------------ setup

    /** Binds the markup of map.html (#nav-banner, #nav-card, #nav-resume). Call after planner.attach(). */
    attach() {
        const $ = id => document.getElementById(id);
        this.$ = {
            banner: $('nav-banner'), next: $('nav-next'), kicker: $('nav-next-kicker'), name: $('nav-next-name'),
            dist: $('nav-next-dist'), total: $('nav-total'), recenter: $('nav-recenter'), stop: $('nav-stop'),
            card: $('nav-card'), photo: $('nav-card-photo'), cardName: $('nav-card-name'), cardSub: $('nav-card-sub'),
            mark: $('nav-card-mark'), pass: $('nav-card-pass'), cardClose: $('nav-card-close'),
            resume: $('nav-resume'), resumeBtn: $('nav-resume-btn'), resumeClose: $('nav-resume-close'),
        };
        const d = this.$;
        d.stop.addEventListener('click', () => this.stop());
        d.recenter.addEventListener('click', () => this.recenter());
        d.mark.addEventListener('click', () => this._mark());
        d.pass.addEventListener('click', () => this._skip());
        d.cardClose.addEventListener('click', () => {
            if (this._card !== null) this._closed.add(this._card);
            this._hideCard();
        });
        d.resumeBtn.addEventListener('click', () => this.start());
        d.resumeClose.addEventListener('click', () => {
            this._saveState(null);
            d.resume.hidden = true;
        });

        this.planner.onStartRequest(() => this.start());
        this.planner.onChange(() => this._onPlanner());
        this.vm.onPositionChange(pos => this._onPosition(pos));

        const map = this.vm.map;
        // A programmatic camera move cancels a gesture that has not started yet (MapLibre stops the handlers): never
        // move the camera while a finger or a button is down on the map.
        map.getCanvasContainer().addEventListener('pointerdown', e => this._pointers.add(e.pointerId), { passive: true });
        const up = e => {
            if (!this._pointers.delete(e.pointerId) || this._pointers.size) return;
            if (this.active && !this.detached) this._follow();
        };
        for (const ev of ['pointerup', 'pointercancel']) window.addEventListener(ev, up, { capture: true, passive: true });
        const detach = e => { if (this.active && e.originalEvent && !this.detached) this._detach(); };
        for (const ev of ['movestart', 'dragstart', 'zoomstart', 'rotatestart', 'pitchstart']) map.on(ev, detach);
        // the compass button means "north up": stop following the bearing (and the position) until "Recentrer"
        document.getElementById('map-controls')?.addEventListener('click', e => {
            if (this.active && e.target.closest?.('[data-control="compass"]')) this._detach();
        }, true);
        // "Centrer" (bottom bar) while navigating = "Recentrer"
        document.getElementById('center-to-pos')?.addEventListener('click', () => {
            if (this.active) this.recenter();
        });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'visible' || !this.active) return;
            this._pointers.clear();
            this._requestWakeLock();
            this._follow({ immediate: true });
        });
    }

    /** Offers "Reprendre le suivi" when the page reopened with the route that was being followed. */
    restoreState() {
        this._ready = true;
        this._syncResume();
    }

    _readState() {
        try { return JSON.parse(localStorage.getItem(STATE_KEY) ?? 'null'); } catch { return null; }
    }

    _saveState(state) {
        try {
            if (state) localStorage.setItem(STATE_KEY, JSON.stringify(state)); else localStorage.removeItem(STATE_KEY);
        } catch { /* private mode: no resume */ }
    }

    _syncResume() {
        const box = this.$?.resume;
        if (!box) return;
        if (this.active || !this._ready) {
            box.hidden = true;
            return;
        }
        const saved = this._readState();
        const route = this.planner.route;
        let offer = false;
        if (saved?.active) {
            if (route?.token === saved.token) {
                offer = this.planner.viewStops().length > 0;
                if (!offer) this._saveState(null);
            } else if (this.planner.store.token !== saved.token) {
                this._saveState(null); // another route (or none) is open now
            }
        }
        box.hidden = !offer;
    }

    // ------------------------------------------------------------------------------------------ start / stop

    /** Starts following the active route. Must run inside a user gesture (compass permission, wake lock). */
    start() {
        if (this.active) return;
        const route = this.planner.route;
        if (!route || !this.planner.viewStops().length) return;
        // inside the gesture, before anything else: iOS asks the compass permission here
        const heading = this.heading.start();
        this.active = true;
        this.token = route.token;
        this.detached = false;
        this._snap = null;
        this._offSince = null;
        this._card = null;
        this._closed.clear();
        this._nextId = null;
        this._requestWakeLock();
        this._saveState({ token: route.token, active: true });

        // iOS "Shake to Undo": no text field may keep an undo history while riding
        document.activeElement?.blur?.();
        this._search()?.reset?.();
        const controls = this._controls();
        controls?.stopFollow?.();
        this.vm.closePopup();

        document.body.classList.add('vm-navigating');
        this.$.resume.hidden = true;
        this.$.banner.hidden = false;
        this.$.recenter.hidden = true;
        this.planner.navigating = true;
        if (window.matchMedia(PHONE_MQ).matches) this.planner.collapsed = true;
        this.planner.setOpen(true); // re-renders the tray ("Démarrer" hidden) -> _onPlanner
        this.planner.recompute({ fromMe: true });
        this._process();
        this._follow({ immediate: true });
        heading.then(() => this._follow());
        clearInterval(this._watchdog);
        this._watchdog = setInterval(() => this._checkCamera(), NAV.watchdog);
    }

    /** Stops the navigation (the route stays open). */
    stop() {
        if (!this.active) return;
        this.active = false;
        this.token = null;
        clearTimeout(this._cameraTimer);
        clearInterval(this._watchdog);
        this.heading.stop();
        this._lock?.release().catch(() => {});
        this._lock = null;
        this._saveState(null);
        this._hideCard();
        this.$.banner.hidden = true;
        document.body.classList.remove('vm-navigating');
        this.planner.navigating = false;
        this.planner.setLineOverride(null);
        this._line = null;
        this._result = null;
        const map = this.vm.map;
        map.easeTo({
            pitch: this.vm.is3D() ? PITCH_3D : 0,
            padding: { top: 0, bottom: 0, left: 0, right: this._dock() },
            duration: reducedMotion() ? 0 : 500,
        });
        queueMicrotask(() => this.planner.setOpen(this.planner.open)); // "Démarrer" again
    }

    async _requestWakeLock() {
        if (!this.active || this._lock || !navigator.wakeLock?.request) return;
        try {
            const lock = await navigator.wakeLock.request('screen');
            if (!this.active) {
                lock.release().catch(() => {});
                return;
            }
            this._lock = lock;
            lock.addEventListener('release', () => { if (this._lock === lock) this._lock = null; });
        } catch { /* refused (battery saver, hidden page...): the screen may sleep */ }
    }

    // ------------------------------------------------------------------------------------------ inputs

    _onPlanner() {
        if (!this.active) {
            this._syncResume();
            return;
        }
        const route = this.planner.route;
        if (!route || route.token !== this.token) {
            this.stop();
            this._syncResume();
            return;
        }
        if (!this.planner.viewStops().length) {
            toast('Itinéraire terminé !', { variant: 'success' });
            this.stop();
            return;
        }
        if (this.planner.result !== this._result) this._setResult(this.planner.result);
        this._process();
    }

    _onPosition(pos) {
        this._pos = pos;
        this._updateCourse(pos);
        if (!this.active) return;
        this._process();
        this._follow();
    }

    _onHeading() {
        if (!this.active || this._moving || this.detached) return;
        const value = this.heading.value;
        if (value === null || Math.abs(angleDelta(this.vm.map.getBearing(), value)) < NAV.bearingJitter) return;
        this._follow();
    }

    /** GPS course while moving: the device's heading + speed, else derived from the last fixes. */
    _updateCourse(pos) {
        let { speed, heading } = pos;
        const now = performance.now();
        if (speed === null || speed === undefined) {
            const prev = this._prevFix;
            if (prev) {
                const d = haversine(prev.lat, prev.lng, pos.lat, pos.lng);
                const dt = (now - prev.t) / 1000;
                if (d >= 8 && dt > 0) {
                    speed = d / dt;
                    heading = bearingBetween(prev.lat, prev.lng, pos.lat, pos.lng);
                    this._prevFix = { lat: pos.lat, lng: pos.lng, t: now };
                } else if (dt > 10) {
                    speed = 0;
                    this._prevFix = { lat: pos.lat, lng: pos.lng, t: now };
                }
            } else {
                this._prevFix = { lat: pos.lat, lng: pos.lng, t: now };
            }
        }
        if (speed === null || speed === undefined) return; // unknown: keep the previous state
        this._moving = speed > NAV.courseSpeed && Number.isFinite(heading);
        if (this._moving) this._course = heading;
    }

    // ------------------------------------------------------------------------------------------ line

    _setResult(result) {
        this._result = result;
        this._snap = null;
        this._offSince = null;
        this._stopAlong = new Map();
        this._line = result?.coordinates?.length > 1 ? new Polyline(result.coordinates) : null;
        if (!this._line) {
            this.planner.setLineOverride(null);
            return;
        }
        // where each stop is along the line: the legs (Valhalla distances) scaled to the drawn geometry
        const line = this._line;
        const scale = result.distance_km > 0 ? line.length / (result.distance_km * 1000) : 1;
        let acc = 0, ok = true;
        result.ids.forEach((id, k) => {
            if (k === 0 && !result.fromMe) {
                this._stopAlong.set(id, 0);
                return;
            }
            const leg = result.legs.get(id);
            if (!leg) { ok = false; return; }
            acc += leg.distance_km * 1000;
            this._stopAlong.set(id, Math.min(line.length, acc * scale));
        });
        if (ok) return;
        // no legs: project the stops on the line, in order (never backwards)
        this._stopAlong.clear();
        let from = 0;
        for (const id of result.ids) {
            const inv = this.vm.getInvaderByDbId(id);
            if (!inv) continue;
            const s = line.snap(inv.lat, inv.lng, from);
            if (!s) continue;
            from = s.i;
            this._stopAlong.set(id, s.along);
        }
    }

    /** Snaps my position on the line: ahead of the last snap first (loops), then anywhere. */
    _snapPosition(pos) {
        const line = this._line;
        if (!line) return null;
        const threshold = this._offRouteDistance();
        let snap = null;
        if (this._snap) {
            const to = line.indexAhead(this._snap.i, this._snap.along, NAV.snapWindow);
            snap = line.snap(pos.lat, pos.lng, this._snap.i, to);
        }
        if (!snap || snap.dist > threshold) {
            const any = line.snap(pos.lat, pos.lng);
            if (!snap || any.dist < snap.dist) snap = any;
        }
        return snap;
    }

    _mode() { return this.planner.route?.mode === 'bicycle' ? 'bicycle' : 'pedestrian'; }

    _offRouteDistance() { return NAV.offRoute[this._mode()]; }

    /** Everything that depends on my position and my view: line, off-route, proximity, banner. */
    _process() {
        if (!this.active) return;
        if (this.planner.result !== this._result) this._setResult(this.planner.result);
        const pos = this._pos ?? this.vm.getUserPosition();
        if (pos && this._line) {
            this._snap = this._snapPosition(pos);
            this.planner.setLineOverride(this._line.rest(this._snap));
            this._checkOffRoute(pos);
        }
        if (pos) this._proximity(pos);
        this._renderBanner(pos);
    }

    _checkOffRoute(pos) {
        const now = performance.now();
        const usable = Number.isFinite(pos.accuracy) && pos.accuracy <= NAV.maxAccuracy;
        if (!usable || this._snap.dist <= this._offRouteDistance()) {
            this._offSince = null;
            return;
        }
        this._offSince ??= now;
        if (now - this._offSince < NAV.offRouteDelay || now - this._lastReroute < NAV.rerouteEvery) return;
        if (this.planner.loading) return;
        this._lastReroute = now;
        this._offSince = null;
        this.planner.recompute({ fromMe: true, silent: true });
    }

    // ------------------------------------------------------------------------------------------ stops

    /** {stop, waypointsBefore}: the next invader to flash in my view, and the waypoints before it. */
    _next() {
        const view = this.planner.viewStops();
        const before = [];
        for (const s of view) {
            if (!s.waypoint) return { stop: s, before, view };
            before.push(s);
        }
        return { stop: view[0] ?? null, before, view, waypointOnly: true };
    }

    _proximity(pos) {
        const { stop, before, view, waypointOnly } = this._next();
        const ids = new Set(view.map(s => s.id));
        for (const id of [...this._pending]) if (!ids.has(id)) this._pending.delete(id);
        const usable = Number.isFinite(pos.accuracy) && pos.accuracy <= NAV.maxAccuracy;
        // waypoints (already flashed by me) on the way: passed silently
        for (const s of waypointOnly ? view.slice(0, 1) : before) {
            if (!usable || this._pending.has(s.id)) continue;
            if (haversine(pos.lat, pos.lng, s.invader.lat, s.invader.lng) > NAV.arrive) continue;
            this._pending.add(s.id);
            this.planner.markDone(s.id, 'passed').catch(() => this._pending.delete(s.id));
        }
        for (const id of [...this._closed]) {
            const inv = this.vm.getInvaderByDbId(id);
            if (!ids.has(id) || !inv || haversine(pos.lat, pos.lng, inv.lat, inv.lng) > NAV.leave) this._closed.delete(id);
        }
        if (this._card !== null) {
            const shown = view.find(s => s.id === this._card);
            const gone = !shown || shown.waypoint || shown.id !== stop?.id || this._pending.has(shown.id);
            const d = shown ? haversine(pos.lat, pos.lng, shown.invader.lat, shown.invader.lng) : Infinity;
            if (gone || d > NAV.leave) this._hideCard();
            else this._paintCardDistance(d);
        }
        if (this._card === null && stop && !waypointOnly && !this._pending.has(stop.id) && !this._closed.has(stop.id)) {
            const d = haversine(pos.lat, pos.lng, stop.invader.lat, stop.invader.lng);
            if (d <= NAV.arrive) this._showCard(stop, d);
        }
    }

    // ------------------------------------------------------------------------------------------ banner

    _renderBanner(pos) {
        const d = this.$;
        const { stop, waypointOnly } = this._next();
        if (!stop) return;
        if (stop.id !== this._nextId) { // the live region is only touched when the next invader changes
            this._nextId = stop.id;
            d.kicker.textContent = waypointOnly ? 'Point de passage' : 'Prochain invader';
            d.name.textContent = formatInvaderName(stop.invader);
        }
        if (!pos) {
            d.dist.textContent = '';
            d.total.textContent = 'Recherche de votre position…';
            return;
        }
        const r = this._result, line = this._line, snap = this._snap;
        let toNext = this._stopAlong.has(stop.id) && snap ? this._stopAlong.get(stop.id) - snap.along : null;
        if (toNext === null || toNext < 0) toNext = haversine(pos.lat, pos.lng, stop.invader.lat, stop.invader.lng);
        d.dist.textContent = formatDistance(toNext);
        if (r && line && snap && line.length > 0) {
            const left = Math.max(0, 1 - snap.along / line.length);
            const word = document.createElement('span');
            word.className = 'vm-nav-word';
            word.textContent = 'reste ';
            d.total.replaceChildren('· ', word, `${formatKm(r.distance_km * left)} · ${formatDuration(r.duration_s * left)}`);
        } else {
            d.total.textContent = this.planner.loading ? 'Calcul de l’itinéraire…' : '';
        }
    }

    // ------------------------------------------------------------------------------------------ arrival card

    _showCard(stop, distance) {
        const d = this.$;
        this._card = stop.id;
        const inv = stop.invader;
        d.cardName.textContent = formatInvaderName(inv);
        this._paintCardDistance(distance);
        d.photo.src = iconUrl(inv.state, false);
        d.photo.classList.add('is-icon');
        this._fillPhoto(inv, stop.id);
        d.mark.disabled = false;
        d.pass.disabled = false;
        d.card.hidden = false;
        document.body.classList.add('vm-nav-arrival');
        try { navigator.vibrate?.([120, 60, 120]); } catch { /* not allowed */ }
        this._follow({ immediate: true }); // the card takes the bottom of the screen
    }

    _paintCardDistance(m) {
        this.$.cardSub.textContent = m < 10 ? 'Vous y êtes !' : `À ${formatDistance(m)}`;
    }

    async _fillPhoto(inv, id) {
        if (!inv.city || inv.inv_id == null) return;
        const key = `${inv.city}_${inv.inv_id}`;
        let src = this._images.get(key);
        if (!src) {
            try {
                src = (await this.vm.api.getInvaderImage(inv.city, inv.inv_id))?.img;
            } catch {
                return;
            }
            if (src) this._images.set(key, src);
        }
        if (src && this._card === id) {
            this.$.photo.src = src;
            this.$.photo.classList.remove('is-icon');
        }
    }

    _hideCard() {
        if (this._card === null && this.$.card.hidden) return;
        this._card = null;
        this.$.card.hidden = true;
        document.body.classList.remove('vm-nav-arrival');
        if (this.active) this._follow({ immediate: true });
    }

    /** "Marquer": claims the invader; the server adds it to my done set and the line is recomputed without it. */
    async _mark() {
        const id = this._card;
        const inv = id === null ? null : this.vm.getInvaderByDbId(id);
        if (!inv) return;
        this._pending.add(id);
        this._hideCard();
        try {
            let res = await this.vm.api.claimInvader(inv.lat, inv.lng);
            if (res?.error) throw new Error(res.error);
            // already marked from elsewhere meanwhile: the toggle just unmarked it, mark it again
            if (res?.claimed === false) res = await this.vm.api.claimInvader(inv.lat, inv.lng);
            if (res?.error) throw new Error(res.error);
            toast(`${formatInvaderName(inv)} marqué !`, { variant: 'success' });
        } catch (err) {
            console.error(err);
            this._pending.delete(id);
            toast('Impossible de marquer cet invader', { variant: 'error' });
        }
        try { await this.vm.refresh(); } catch (err) { console.error(err); } // -> planner: poll, view, recompute
    }

    /** "Passer": out of my view (personal), the line is recomputed without it. */
    async _skip() {
        const id = this._card;
        if (id === null) return;
        this._pending.add(id);
        this._hideCard();
        try {
            await this.planner.markDone(id, 'skipped');
        } catch (err) {
            this._pending.delete(id);
            toast(err.message, { variant: 'error' });
        }
    }

    // ------------------------------------------------------------------------------------------ camera

    _dock() {
        return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--map-dock')) || 0;
    }

    /** Camera padding: me in the lower third of the map area left free by the bars, the banner and the card. */
    _padding() {
        const pad = this.vm.overlayPadding(12);
        const h = window.innerHeight;
        let top = pad.top, bottom = pad.bottom;
        const banner = this.$.banner.getBoundingClientRect();
        if (!this.$.banner.hidden && banner.height) top = Math.max(top, banner.bottom + 12);
        const card = this.$.card.getBoundingClientRect();
        if (!this.$.card.hidden && card.height) bottom = Math.max(bottom, h - card.top + 12);
        const free = Math.max(0, h - top - bottom);
        return {
            top: Math.round(top + free / 3), bottom: Math.round(bottom),
            left: Math.round(pad.left), right: Math.round(Math.max(pad.right, this._dock())),
        };
    }

    _bearing() {
        if (this._moving && this._course !== null) return this._course;
        if (this.heading.value !== null) return this.heading.value;
        return this._course; // stopped without a compass: keep the last course (null: keep the map's)
    }

    /** Moves the camera on me (throttled; `immediate` skips the throttle). */
    _follow({ immediate = false } = {}) {
        if (!this.active || this.detached) return;
        const pos = this._pos ?? this.vm.getUserPosition();
        if (!pos) return;
        const now = performance.now();
        clearTimeout(this._cameraTimer);
        if (this._pointers.size) return; // a gesture may be starting: the pointerup handler follows again
        if (!immediate && now - this._lastCamera < NAV.cameraThrottle) {
            this._cameraTimer = setTimeout(() => this._follow(), NAV.cameraThrottle - (now - this._lastCamera));
            return;
        }
        this._lastCamera = now;
        const camera = {
            center: [pos.lng, pos.lat], zoom: NAV.zoom[this._mode()], pitch: NAV.pitch, padding: this._padding(),
        };
        const bearing = this._bearing();
        if (bearing !== null) camera.bearing = bearing;
        if (reducedMotion()) camera.duration = 0;
        else Object.assign(camera, { duration: immediate ? 700 : 900, easing: easeOut });
        this.vm.map.easeTo(camera);
    }

    /** Something else moved the camera (no user gesture: those detach it) -> back on me. */
    _checkCamera() {
        const map = this.vm.map;
        const pos = this._pos ?? this.vm.getUserPosition();
        if (!this.active || this.detached || !pos || map.isMoving() || this._pointers.size) return;
        const c = map.getCenter();
        const off = haversine(c.lat, c.lng, pos.lat, pos.lng) > 3
            || Math.abs(map.getPitch() - NAV.pitch) > 1 || Math.abs(map.getZoom() - NAV.zoom[this._mode()]) > 0.05;
        if (off) this._follow({ immediate: true });
    }

    _detach() {
        this.detached = true;
        clearTimeout(this._cameraTimer);
        this.$.recenter.hidden = false;
    }

    /** "Recentrer": the camera follows me again. */
    recenter() {
        if (!this.active) return;
        this.detached = false;
        this._pointers.clear(); // a lost pointerup must not freeze the camera
        this.$.recenter.hidden = true;
        this._follow({ immediate: true });
    }
}
