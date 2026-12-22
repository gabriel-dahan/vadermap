// Search field of the top bar (accessible combobox).
//  - An invader id ("PA_12", "pa 12", "PA12", "pa_1") lists the matching invaders of the loaded data; choosing one
//    flies to it and opens its popup.
//  - Any other text queries Photon (komoot, keyless; Nominatim forbids autocomplete) for places, biased towards
//    the map centre; choosing one flies there (fits its extent when it has one).
// Privacy: Photon only receives the query and the (rounded) map centre — nothing about the user or the invaders.
import { escapeHtml, formatInvaderName, stateLabel } from '../utils.js';
import { iconUrl } from '../invader/icons.js';

const PHOTON_URL = 'https://photon.komoot.io/api/';
const DEBOUNCE_MS = 300;
const MIN_PLACE_CHARS = 3;
const MAX_INVADERS = 8;
const PLACES_LIMIT = 5;
/** City code (letters) + number, with an optional separator. */
const INVADER_ID_RE = /^\s*([a-z]{2,6})[\s_\-.]*(\d{1,5})\s*$/i;
const STATE_TONE = { 0: 'ok', 1: 'missing', 2: 'destroyed', 3: 'damaged' };
/** Zoom (MapLibre) for a place without extent, by OSM type. */
const PLACE_ZOOM = { country: 5, state: 7, county: 9, city: 12, town: 13, village: 14, district: 14, locality: 15, street: 16, house: 18 };

const PIN = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 21s-6.5-6.2-6.5-11.2a6.5 6.5 0 0 1 13 0C18.5 14.8 12 21 12 21z"/><circle cx="12" cy="9.8" r="2.3"/></svg>';

export class MapSearch {
    /**
     * @param {import('./vadermap.js').VaderMap} vaderMap
     * @param {HTMLElement} root the `#map-search` element (input, clear button, panel with listbox + status)
     */
    constructor(vaderMap, root) {
        this.vm = vaderMap;
        this.root = root;
        this.input = root.querySelector('input');
        this.clearBtn = root.querySelector('.vm-search-clear');
        this.panel = root.querySelector('.vm-search-panel');
        this.list = root.querySelector('[role="listbox"]');
        this.status = root.querySelector('.vm-search-status');
        this.results = [];
        this.active = -1;
        this._timer = null;
        this._abort = null;
        this._seq = 0;
        this._bind();
    }

    _bind() {
        // Long hint on wide screens, short one on phones (the field is narrow there).
        const wide = window.matchMedia('(min-width: 641px)');
        const hint = () => { this.input.placeholder = wide.matches ? 'Invader (PA_12) ou lieu…' : 'Rechercher…'; };
        wide.addEventListener('change', hint);
        hint();

        this._bindInput();
        // Height of the visible area (minus the virtual keyboard): the results panel stops above it.
        const vv = window.visualViewport;
        if (vv) {
            const sync = () => document.documentElement.style.setProperty('--vm-vvh', `${Math.round(vv.height)}px`);
            vv.addEventListener('resize', sync);
            sync();
        }
        this.clearBtn.addEventListener('click', () => {
            this.input.value = '';
            this._onInput();
            this.input.focus();
        });
        // Options: pointerdown keeps the focus in the input, click chooses.
        this.list.addEventListener('pointerdown', e => e.preventDefault());
        this.list.addEventListener('click', e => {
            const li = e.target.closest('[role="option"]');
            if (li) this._choose(Number(li.dataset.index));
        });
        this.list.addEventListener('pointermove', e => {
            const li = e.target.closest('[role="option"]');
            if (li) this._setActive(Number(li.dataset.index), false);
        });
        this.root.addEventListener('focusout', e => {
            if (this.root.contains(e.relatedTarget)) return;
            document.body.classList.remove('vm-searching');
            this._close();
        });
        document.addEventListener('pointerdown', e => {
            if (!this.root.contains(e.target)) this._close();
        });
    }

    /** Listeners of the <input> itself (bound again when reset() swaps the element). */
    _bindInput() {
        this.input.addEventListener('input', () => this._onInput());
        this.input.addEventListener('keydown', e => this._onKey(e));
        this.input.addEventListener('focus', () => {
            document.body.classList.add('vm-searching');
            if (this.results.length || this.status.textContent) this._open();
        });
    }

    /**
     * Empties the field, closes the results and drops the field's undo history: the <input> is replaced by a fresh
     * clone. iOS offers "Shake to Undo" ("Annuler la saisie ?") as long as a text field keeps an undo history, which
     * pops up on every bump while riding with the map open (live navigation calls this when it starts).
     */
    reset() {
        clearTimeout(this._timer);
        this._abort?.abort();
        this._abort = null;
        this._seq++;
        const old = this.input;
        old.blur();
        const fresh = old.cloneNode(false); // attributes only (id, aria-*, placeholder): no value, no history
        fresh.value = '';
        fresh.removeAttribute('aria-activedescendant');
        fresh.setAttribute('aria-expanded', 'false');
        old.replaceWith(fresh);
        this.input = fresh;
        this._bindInput();
        this.clearBtn.hidden = true;
        document.body.classList.remove('vm-searching');
        this._show([], '');
        this._close();
    }

    // ---------------------------------------------------------------------------------------- querying

    _onInput() {
        const q = this.input.value.trim();
        this.clearBtn.hidden = this.input.value === '';
        clearTimeout(this._timer);
        this._abort?.abort();
        this._abort = null;
        const seq = ++this._seq;

        if (!q) {
            this._show([], '');
            this._close();
            return;
        }
        const invaders = this._matchInvaders(q);
        if (invaders) {
            this._show(invaders, invaders.length ? '' : `Aucun invader « ${q.toUpperCase().replace(/\s+/g, '_')} » sur la carte.`);
            return;
        }
        if (q.length < MIN_PLACE_CHARS) {
            this._show([], 'Tapez un identifiant (PA_12) ou au moins 3 lettres.');
            return;
        }
        this._show([], 'Recherche…', true);
        this._timer = setTimeout(() => this._queryPlaces(q, seq), DEBOUNCE_MS);
    }

    /** Invaders matching an id-like query, or null when the query is not an invader id of a known city. */
    _matchInvaders(q) {
        const m = INVADER_ID_RE.exec(q);
        if (!m) return null;
        const city = m[1].toUpperCase();
        const digits = m[2].replace(/^0+(?=\d)/, '');
        const known = (this.vm.cities && city in this.vm.cities) || this.vm.data.invaders.some(i => i.city === city);
        if (!known) return null;
        return this.vm.data.invaders
            .filter(i => i.city === city && i.inv_id != null && String(i.inv_id).startsWith(digits))
            .sort((a, b) => (String(a.inv_id) === digits ? -1 : 0) - (String(b.inv_id) === digits ? -1 : 0)
                || a.inv_id - b.inv_id)
            .slice(0, MAX_INVADERS)
            .map(inv => ({ kind: 'invader', invader: inv }));
    }

    async _queryPlaces(q, seq) {
        const controller = new AbortController();
        this._abort = controller;
        const center = this.vm.map.getCenter();
        const params = new URLSearchParams({
            q,
            limit: String(PLACES_LIMIT),
            lang: 'fr',
            lat: center.lat.toFixed(2),
            lon: center.lng.toFixed(2),
        });
        try {
            const r = await fetch(`${PHOTON_URL}?${params}`, {
                signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer',
            });
            if (!r.ok) throw new Error(`Photon HTTP ${r.status}`);
            const json = await r.json();
            if (seq !== this._seq) return;
            const places = (json.features ?? []).map(f => ({ kind: 'place', feature: f })).filter(p => this._placeName(p.feature));
            this._show(places, places.length ? '' : 'Aucun lieu trouvé.');
        } catch (err) {
            if (err.name === 'AbortError' || seq !== this._seq) return;
            console.error(err);
            this._show([], 'Recherche de lieux indisponible.');
        } finally {
            if (this._abort === controller) this._abort = null;
        }
    }

    // ---------------------------------------------------------------------------------------- rendering

    _placeName(f) {
        const p = f.properties ?? {};
        if (p.name) return p.name;
        if (p.street) return [p.housenumber, p.street].filter(Boolean).join(' ');
        return '';
    }

    _placeDetails(f) {
        const p = f.properties ?? {};
        const name = this._placeName(f);
        const parts = [p.street && p.name ? p.street : null, p.postcode, p.city, p.state, p.country];
        return [...new Set(parts.filter(x => x && x !== name))].join(', ');
    }

    _optionHtml(r) {
        if (r.kind === 'invader') {
            const inv = r.invader;
            const claimed = this.vm.hasInvader(inv);
            const tone = STATE_TONE[inv.state] ?? 'ok';
            return `<img class="vm-search-thumb" src="${iconUrl(inv.state, claimed)}" alt="">
                <span class="vm-search-text">
                    <span class="vm-search-title vm-mono">${escapeHtml(formatInvaderName(inv))}</span>
                    <span class="vm-search-sub">${claimed ? 'Marqué' : 'Non marqué'}</span>
                </span>
                <span class="vm-badge vm-tone-${tone}">${escapeHtml(stateLabel(inv.state))}</span>`;
        }
        return `<span class="vm-search-thumb is-place">${PIN}</span>
            <span class="vm-search-text">
                <span class="vm-search-title">${escapeHtml(this._placeName(r.feature))}</span>
                <span class="vm-search-sub">${escapeHtml(this._placeDetails(r.feature))}</span>
            </span>`;
    }

    _show(results, message, busy = false) {
        this.results = results;
        this.active = -1;
        this.input.removeAttribute('aria-activedescendant');
        this.list.replaceChildren(...results.map((r, i) => {
            const li = document.createElement('li');
            li.id = `map-search-opt-${i}`;
            li.className = `vm-search-option vm-menu-item is-${r.kind}`;
            li.setAttribute('role', 'option');
            li.setAttribute('aria-selected', 'false');
            li.dataset.index = String(i);
            li.innerHTML = this._optionHtml(r);
            return li;
        }));
        this.list.hidden = results.length === 0;
        this.status.textContent = message;
        this.status.hidden = !message;
        this.root.classList.toggle('is-busy', busy);
        if (results.length || message) this._open(); else this._close();
    }

    _open() {
        if (document.activeElement !== this.input && !this.root.contains(document.activeElement)) return;
        this.panel.hidden = false;
        this.input.setAttribute('aria-expanded', String(this.results.length > 0));
    }

    _close() {
        this.panel.hidden = true;
        this.input.setAttribute('aria-expanded', 'false');
        this.input.removeAttribute('aria-activedescendant');
    }

    _setActive(index, scroll = true) {
        const options = this.list.querySelectorAll('[role="option"]');
        if (!options.length) return;
        this.active = (index + options.length) % options.length;
        options.forEach((li, i) => {
            const on = i === this.active;
            li.setAttribute('aria-selected', String(on));
            li.classList.toggle('is-active', on);
        });
        const li = options[this.active];
        this.input.setAttribute('aria-activedescendant', li.id);
        if (scroll) li.scrollIntoView({ block: 'nearest' });
    }

    _onKey(e) {
        const open = !this.panel.hidden && this.results.length > 0;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (!this.results.length) return;
            e.preventDefault();
            if (this.panel.hidden) this._open();
            this._setActive(this.active < 0 && e.key === 'ArrowUp' ? -1 : this.active + (e.key === 'ArrowDown' ? 1 : -1));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (open) this._choose(this.active >= 0 ? this.active : 0);
        } else if (e.key === 'Escape') {
            if (!this.panel.hidden) {
                e.preventDefault();
                this._close();
            } else if (this.input.value) {
                e.preventDefault();
                this.input.value = '';
                this._onInput();
            }
        }
    }

    // ---------------------------------------------------------------------------------------- choosing

    _choose(index) {
        const r = this.results[index];
        if (!r) return;
        this._close();
        this.input.blur(); // hides the virtual keyboard on phones
        if (r.kind === 'invader') {
            this.input.value = formatInvaderName(r.invader);
            this.vm.focusInvader(r.invader);
        } else {
            this.input.value = this._placeName(r.feature);
            this._flyToPlace(r.feature);
        }
        this.clearBtn.hidden = this.input.value === '';
    }

    _flyToPlace(f) {
        const [lng, lat] = f.geometry.coordinates;
        const ext = f.properties?.extent; // [lon1, lat1, lon2, lat2] (Photon: west, north, east, south)
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const map = this.vm.map;
        if (Array.isArray(ext) && ext.length === 4) {
            const bounds = [[Math.min(ext[0], ext[2]), Math.min(ext[1], ext[3])], [Math.max(ext[0], ext[2]), Math.max(ext[1], ext[3])]];
            map.fitBounds(bounds, { padding: this.vm.overlayPadding(), maxZoom: 17, ...(reduce ? { duration: 0 } : {}) });
        } else {
            const type = f.properties?.type ?? f.properties?.osm_value;
            const camera = { center: [lng, lat], zoom: PLACE_ZOOM[type] ?? 16, essential: true };
            if (reduce) camera.duration = 0;
            map.flyTo(camera);
        }
    }
}
