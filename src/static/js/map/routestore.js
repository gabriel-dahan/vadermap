// RouteStore: the named, shared routes of the server (/api/routes, see the "Named routes" API) and the route that is
// currently open on this device ("active" route, remembered in localStorage so it reopens after a reload).
//
// Every named-route API call lives here. The active route is kept fresh by short polling:
//   - every `pollMs` (5 s; window.VM_ROUTE_POLL_MS overrides it, for the tests) while a route is active and the page
//     is visible,
//   - immediately when the page becomes visible again,
//   - on demand through poll() (the map calls it after every data change: a claim adds a server-side "done" row).
// A poll sends ?since=<version>&done=<my done count>: the server answers {"changed": false} when nothing moved.
//
// Listeners (onChange) receive (route | null, {reason}) after every change of the active route, its stops, its done
// set, its name or its mode. `route` is the route JSON of the API (stops ordered, done = my rows only).
import { toast } from '../ui/modals.js';

const ACTIVE_KEY = 'vadermap.activeRoute';
const DEFAULT_POLL_MS = 5000;
export const ROUTE_MAX_STOPS = 50;

/** Error of a named-route API call: `status` = HTTP status (0 = network error). */
export class RouteApiError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

async function request(method, url, body) {
    let response;
    try {
        response = await fetch(url, {
            method,
            headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            cache: 'no-store',
        });
    } catch {
        throw new RouteApiError('Connexion impossible : vérifiez votre réseau.', 0);
    }
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) {
        const fallback = response.status === 404 ? 'Itinéraire introuvable.' : 'Action impossible pour le moment.';
        throw new RouteApiError(data?.error || fallback, response.status);
    }
    return data;
}

const enc = encodeURIComponent;

export class RouteStore {
    /** @param {{pollMs?: number}} options */
    constructor({ pollMs } = {}) {
        this.pollMs = pollMs ?? (Number(window.VM_ROUTE_POLL_MS) || DEFAULT_POLL_MS);
        /** Route JSON of the active route, or null. */
        this.route = null;
        /** Token of the active route (also set while it is being opened). */
        this.token = null;
        this._listeners = new Set();
        this._ticket = 0;        // every request that may update the route takes a ticket...
        this._applied = 0;       // ...and an older answer never overwrites a newer one (unless its version is newer)
        this._polling = null;    // pending poll promise (polls are coalesced)
        this._timer = null;
        try { sessionStorage.removeItem('vadermap.route'); } catch { /* the pre-named-routes selection: obsolete */ }
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') this.poll();
            this._schedule();
        });
    }

    // ------------------------------------------------------------------------------------------ state

    onChange(callback) {
        this._listeners.add(callback);
        return () => this._listeners.delete(callback);
    }

    _emit(reason) {
        for (const cb of [...this._listeners]) {
            try { cb(this.route, { reason }); } catch (err) { console.error(err); }
        }
    }

    get active() { return this.route !== null; }

    /** Token remembered from a previous visit (localStorage), or null. */
    savedToken() {
        try { return localStorage.getItem(ACTIVE_KEY); } catch { return null; }
    }

    _remember(token) {
        try {
            if (token) localStorage.setItem(ACTIVE_KEY, token); else localStorage.removeItem(ACTIVE_KEY);
        } catch { /* private mode: not remembered */ }
    }

    /** Applies a route JSON coming from the server (ticket = the request's ticket). */
    _apply(data, ticket, reason) {
        if (!data || data.token !== this.token) return false;
        const newer = !this.route || ticket > this._applied || data.version > this.route.version;
        if (!newer) return false;
        this._applied = Math.max(this._applied, ticket);
        this.route = data;
        this._emit(reason);
        return true;
    }

    /** Forgets the active route on this device (the route itself is untouched). */
    clear() {
        const had = this.token !== null;
        this.token = null;
        this.route = null;
        this._remember(null);
        this._schedule();
        if (had) this._emit('clear');
    }

    _gone() {
        toast('Cet itinéraire a été supprimé.', { variant: 'error' });
        this.clear();
    }

    // ------------------------------------------------------------------------------------------ reading

    /** Opens (and joins) a route, which becomes the active one. Rejects with a RouteApiError. */
    async open(token) {
        this.token = token;
        const ticket = ++this._ticket;
        let data;
        try {
            data = await request('GET', `/api/routes/${enc(token)}`);
        } catch (err) {
            if (this.token === token) {
                this.token = this.route?.token ?? null; // back to the previous route, if any
                if (err.status === 404 && this.savedToken() === token) this._remember(this.token);
            }
            throw err;
        }
        if (this.token !== token) return data; // another route was opened meanwhile
        this.route = null;
        this._remember(token);
        this._apply(data, ticket, 'open');
        this._schedule();
        return data;
    }

    /**
     * The routes I am a member of: [{token, name, mode, stops, remaining, owner, is_owner, members, updated_at}].
     * The server drops my empty, unshared routes on the way, except the active one (?keep=).
     */
    async list() {
        const data = await request('GET', this.token ? `/api/routes?keep=${enc(this.token)}` : '/api/routes');
        return Array.isArray(data?.routes) ? data.routes : [];
    }

    /** Checks the active route for changes (no-op when nothing is active; concurrent calls are coalesced). */
    poll() {
        if (!this.route) return Promise.resolve();
        if (this._polling) {
            this._pollAgain = true;
            return this._polling;
        }
        const { token, version } = this.route;
        const done = this.route.done.length;
        const ticket = ++this._ticket;
        this._polling = (async () => {
            try {
                const data = await request('GET', `/api/routes/${enc(token)}?since=${version}&done=${done}`);
                if (data && data.changed !== false) this._apply(data, ticket, 'poll');
            } catch (err) {
                if (err.status === 404 && this.token === token) this._gone();
                // network errors: silent, the next poll retries
            } finally {
                this._polling = null;
                if (this._pollAgain) {
                    this._pollAgain = false;
                    this.poll();
                }
            }
        })();
        return this._polling;
    }

    _schedule() {
        clearInterval(this._timer);
        this._timer = null;
        if (this.token && document.visibilityState === 'visible' && this.pollMs > 0) {
            this._timer = setInterval(() => this.poll(), this.pollMs);
        }
    }

    /** Changes the polling period (ms; 0 stops the timer). */
    setPollInterval(ms) {
        this.pollMs = ms;
        this._schedule();
    }

    // ------------------------------------------------------------------------------------------ editing

    /** Creates a route (I am its owner) and makes it the active one. */
    async create({ name, mode, invaderIds } = {}) {
        const body = {};
        if (name) body.name = name;
        if (mode) body.mode = mode;
        if (invaderIds?.length) body.invader_ids = invaderIds;
        const data = await request('POST', '/api/routes', body);
        this.token = data.token;
        this.route = null;
        this._remember(data.token);
        this._apply(data, ++this._ticket, 'create');
        this._schedule();
        return data;
    }

    /**
     * Runs an edit of the active route: `local(route)` applies it optimistically to a copy (instant feedback), then
     * the server's answer replaces it. On failure the route is re-read and the error is rethrown.
     */
    async _edit(method, path, body, local, reason) {
        const route = this.route;
        if (!route) throw new RouteApiError('Aucun itinéraire ouvert.', 0);
        const { token } = route;
        const ticket = ++this._ticket;
        if (local) {
            const copy = structuredClone(route);
            local(copy);
            this.route = copy;
            this._applied = Math.max(this._applied, ticket);
            this._emit(reason);
        }
        try {
            const data = await request(method, `/api/routes/${enc(token)}${path}`, body);
            this._apply(data, ticket, reason);
            return data;
        } catch (err) {
            if (this.token !== token) throw err;
            if (err.status === 404) {
                this._gone();
            } else if (local) {
                this._applied = 0; // let the fresh copy in
                this.poll();
            }
            throw err;
        }
    }

    addStop(invaderId) {
        return this._edit('POST', '/stops', { invader_id: invaderId }, r => {
            if (!r.stops.some(s => s.invader_id === invaderId)) {
                r.stops.push({ invader_id: invaderId, added_at: new Date().toISOString() });
            }
        }, 'stops');
    }

    removeStop(invaderId) {
        return this._edit('DELETE', `/stops/${enc(invaderId)}`, undefined, r => {
            r.stops = r.stops.filter(s => s.invader_id !== invaderId);
        }, 'stops');
    }

    /** New order: the listed invaders first, in that order, then the others in their previous relative order. */
    reorder(invaderIds) {
        return this._edit('PUT', '/order', { invader_ids: invaderIds }, r => {
            const byId = new Map(r.stops.map(s => [s.invader_id, s]));
            const listed = invaderIds.map(id => byId.get(id)).filter(Boolean);
            const rest = r.stops.filter(s => !invaderIds.includes(s.invader_id));
            r.stops = [...listed, ...rest];
        }, 'order');
    }

    rename(name) {
        return this._edit('PATCH', '', { name }, r => { r.name = name; }, 'name');
    }

    /** @param {'pedestrian'|'bicycle'} mode */
    setMode(mode) {
        return this._edit('PATCH', '', { mode }, r => { r.mode = mode; }, 'mode');
    }

    /** Personal progress: `kind` = 'skipped' (Passer) | 'passed' (waypoint reached while navigating). */
    markDone(invaderId, kind) {
        return this._edit('POST', '/done', { invader_id: invaderId, kind }, r => {
            if (!r.done.some(d => d.invader_id === invaderId)) r.done.push({ invader_id: invaderId, kind });
        }, 'done');
    }

    /** Owner: deletes the route for everyone; member: leaves it. Returns {deleted} or {left}. */
    async deleteOrLeave(token = this.token) {
        const data = await request('DELETE', `/api/routes/${enc(token)}`);
        if (token === this.token) this.clear();
        return data;
    }

    /** Renames any route of mine (the active one goes through rename() for the optimistic update). */
    async renameRoute(token, name) {
        if (token === this.token && this.route) return this.rename(name);
        return request('PATCH', `/api/routes/${enc(token)}`, { name });
    }
}
