// VaderMap controller (MapLibre GL JS): base map, invaders source + clusters, popup, geolocation,
// filters (state only: the chips live in filters.js), add gesture and the `ctx` object used by the invader dialogs.
// Requires the global `maplibregl` (map.html).
import { VaderAPI } from '../api.js';
import { toast } from '../ui/modals.js';
import { formatInvaderName, stateLabel } from '../utils.js';
import { openAddDialog, openInvaderSheet, openRenameDialog } from '../invader/dialogs.js';
import { ICON_FILES, POINTER_URL, iconFile, iconFileUrl, iconUrl } from '../invader/icons.js';
import * as C from './config.js';
import { AddGesture } from './gestures.js';
import { circleRing, ringBounds } from './geo.js';
import {
    BUILDINGS_3D_LAYER, CLUSTER_IMAGE_EXPR, CLUSTER_IMAGE_PREFIX, FAV_IMAGE, STOP_IMAGE_PREFIX, TERRAIN_SOURCE_ID, buildStyle,
    clusterImage, favImage, stopImage, terrainSource,
} from './styles.js';

const INVADERS_SOURCE = 'invaders';
const POSITION_SOURCE = 'user-position';
const POINTER_IMAGE = 'user-pointer';

export const LAYERS = {
    accuracyFill: 'user-accuracy-fill',
    accuracyLine: 'user-accuracy-line',
    pointer: 'user-pointer',
    glow: 'invader-glow',
    clusters: 'invader-clusters',
    invaders: 'invaders',
    favorites: 'invader-favorites',
};

const EMPTY = { type: 'FeatureCollection', features: [] };
const CLAIM_FILTERS = ['claimed', 'unclaimed'];
const STATE_FILTERS = ['active', 'inexistent', 'damaged', 'broken'];
const STATE_FILTER = { 0: 'active', 1: 'inexistent', 2: 'broken', 3: 'damaged' };
const STATE_TONE = { 0: 'ok', 1: 'missing', 2: 'destroyed', 3: 'damaged' };
/** Neon colours of the map layers (theme.css --vm-state-* / --vm-accent; the map canvas cannot read CSS variables). */
const NEON = { ok: '#2ee66b', missing: '#9aa3b2', destroyed: '#ff4d5e', damaged: '#ffb020', accent: '#22e5ff', primary: '#7c59fa' };
/** Font of the cluster counts (drawn on a canvas, see styles.js clusterImage). */
const CLUSTER_COUNT_FONT = "'Silkscreen', 'JetBrains Mono', monospace";

const QUICK_SVG = d => `<svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" fill="currentColor"><path d="${d}"/></svg>`;
/** Glyphs of the popup quick buttons (same pixel style as the fiche: heart, check, invader). */
const QUICK_ICON = {
    heart: QUICK_SVG('M3 2h3v1h1v1h2V3h1V2h3v1h1v1h1v4h-1v1h-1v1h-1v1h-1v1h-1v1H9v1H7v-1H6v-1H5v-1H4v-1H3V9H2V8H1V4h1V3h1zm0 2v3h1v1h1v1h1v1h1v1h2v-1h1V9h1V8h1V7h1V4h-1V3h-2v1h-1v1H7V4H6V3H4v1z'),
    heartOn: QUICK_SVG('M3 2h3v1h1v1h2V3h1V2h3v1h1v1h1v4h-1v1h-1v1h-1v1h-1v1h-1v1H9v1H7v-1H6v-1H5v-1H4v-1H3V9H2V8H1V4h1V3h1z'),
    check: QUICK_SVG('M6.5 11.2 3.3 8l1.1-1.1 2.1 2.1 5.1-5.1 1.1 1.1z'),
    invader: '<span class="vm-invader-glyph" aria-hidden="true"></span>',
};

function prefersReducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Resolves once the display font can be drawn on a canvas (or after `ms`, falling back to monospace). */
function loadDisplayFont(ms = 1500) {
    if (!document.fonts?.load) return Promise.resolve();
    return Promise.race([
        document.fonts.load("700 13px 'Silkscreen'").catch(() => {}),
        new Promise(resolve => setTimeout(resolve, ms)),
    ]);
}

function readStorage(key) {
    try { return localStorage.getItem(key); } catch { return null; }
}

function writeStorage(key, value) {
    try { localStorage.setItem(key, value); } catch { /* private mode: the choice just is not remembered */ }
}

/** Draws an image into a size x size square (like Leaflet's iconSize) at the device pixel ratio. */
function rasterize(source, size, ratio) {
    const px = Math.round(size * ratio);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = px;
    const g = canvas.getContext('2d');
    g.drawImage(source, 0, 0, px, px);
    return g.getImageData(0, 0, px, px);
}

export class VaderMap {
    /**
     * @param {string} containerId id of the map element
     * @param {{fitToPosition?: boolean}} options fitToPosition: fit the first geolocation fix (false for deep links)
     */
    constructor(containerId, { fitToPosition = true } = {}) {
        this.containerId = containerId;
        this.fitToPosition = fitToPosition;
        this.api = new VaderAPI();
        this.map = null;
        this.data = { invaders: [] };
        this.favorites = new Set(); // db ids of my favourites (personal, from /api/map)
        this.currentUser = null;
        this.cities = {};
        this.filters = [];
        this.filtered = [];      // invaders on the map after filters
        this.position = null;    // {lat, lng, accuracy} of the last geolocation fix
        this.geoLoc = false;     // geolocation currently available ("Centrer" enabled)
        this._fittedToPosition = false;
        this._popup = null;      // {popup, invaderId, lat, lng}
        this._checkPopupClustered = false;
        this._invadersData = EMPTY; // GeoJSON currently fed to the invaders source (re-fed after a style switch)
        this._positionData = EMPTY; // same for the geolocation pointer + accuracy circle
        this._iconSources = new Map(); // image id -> decoded HTMLImageElement (re-rasterized per devicePixelRatio)
        this._baseStyle = null;
        this._3d = false;
        this._styleToken = 0;
        this._listeners = { position: new Set(), style: new Set(), '3d': new Set(), filters: new Set(), data: new Set() };
        this._images = new Map(); // 'CITY_ID' -> image URL (popup images, fetched once)
        this._overlays = [];      // extra sources/layers that must survive style switches (route, street photos)
        this._clickHandlers = []; // (event, {hadPopup}) => boolean: handle a click on empty map
        /** Providers of extra actions in the invader popup: (invader) => HTMLElement | null (routing.js). */
        this.popupActions = [];
        this._dock = 0;           // px of the map covered by the docked side panel (see setDock)

        this.centerBtn = document.getElementById('center-to-pos');
        this.centerBtnContainer = document.getElementById('center-to-pos-container');
        this.centerTip = document.getElementById('center-to-pos-tip');

        const self = this;
        /** Context for the invader dialogs (see js/invader/dialogs.js). */
        this.ctx = {
            api: this.api,
            get currentUser() { return self.currentUser; },
            get cities() { return self.cities; },
            getInvaderByPos: (lat, lng) => this.getInvaderByPos(lat, lng),
            getInvaderById: (city, invId) => this.getInvaderById(city, invId),
            invaderCount: () => this.data.invaders.length,
            hasInvader: invader => this.hasInvader(invader),
            isFavorite: invader => this.isFavorite(invader),
            toggleFavorite: invader => this.toggleFavorite(invader),
            iconUrl: (state, claimed) => iconUrl(state, claimed),
            refresh: () => this.refresh(),
        };
    }

    // ------------------------------------------------------------------------------------------ init

    async init() {
        const [data, user, cities] = await Promise.all([
            this.api.getMapData(), this.api.getCurrentUser(), this.api.getCities()]);
        this.data = data;
        this.favorites = new Set(data.favorites ?? []);
        this.currentUser = user.current_user;
        this.cities = cities.cities;

        this._baseStyle = this._initialBaseStyle();
        this._3d = readStorage(C.STORAGE_3D) === '1';
        await Promise.all([this._loadIconSources(), loadDisplayFont()]);
        const style = await this._styleObject(this._baseStyle);
        this.map = new maplibregl.Map({
            container: this.containerId,
            style,
            center: C.INITIAL_CENTER,
            zoom: C.INITIAL_ZOOM,
            pitch: this._3d ? C.PITCH_3D : 0,
            maxZoom: C.MAX_ZOOM,
            maxBounds: C.MAX_BOUNDS,
            attributionControl: false,
        });
        this.map.addControl(new maplibregl.AttributionControl(), 'bottom-right');
        // Images (and our sources/layers, which live in the style object) are lost on every setStyle.
        this.map.on('style.load', () => this._registerImages());
        // Cluster badges are generated on demand, per count (and regenerated after a style switch).
        this.map.on('styleimagemissing', e => {
            const ratio = window.devicePixelRatio || 1;
            const img = clusterImage(e.id, this._baseStyle, ratio, CLUSTER_COUNT_FONT)
                ?? stopImage(e.id, ratio, CLUSTER_COUNT_FONT);
            if (img && !this.map.hasImage(e.id)) this.map.addImage(e.id, img.data, { pixelRatio: img.pixelRatio });
        });
        this.map.on('resize', () => this._syncTerrain());
        this._watchPixelRatio();
        // 'load' is fired from the render loop only: when everything is loaded but no frame follows (e.g. every tile
        // request failed), nudge a repaint so that init never hangs.
        await new Promise(resolve => {
            const nudge = setInterval(() => { if (this.map.loaded()) this.map.triggerRepaint(); }, 250);
            this.map.once('load', () => { clearInterval(nudge); resolve(); });
        });
        this._registerImages();
        this._collapseAttribution();

        this._bindMapEvents();
        this.addGesture = new AddGesture(this.map, lngLat => this.startAdd(lngLat.lat, lngLat.lng));
        this._render();
        this._initGeolocation();
    }

    /** Decodes the icons once (<img> decodes SVG too, unlike createImageBitmap). */
    async _loadIconSources() {
        const entries = [...ICON_FILES.map(f => [f, iconFileUrl(f)]), [POINTER_IMAGE, POINTER_URL]];
        await Promise.all(entries.map(async ([id, url]) => {
            const img = new Image();
            img.src = url;
            await img.decode();
            this._iconSources.set(id, img);
        }));
    }

    /** (Re-)registers every map image at the current devicePixelRatio; idempotent. */
    _registerImages() {
        const ratio = window.devicePixelRatio || 1;
        for (const [id, img] of this._iconSources) {
            const size = id === POINTER_IMAGE ? C.POINTER_SIZE : C.ICON_SIZE;
            if (this.map.hasImage(id)) this.map.removeImage(id);
            this.map.addImage(id, rasterize(img, size, ratio), { pixelRatio: ratio });
        }
        if (this.map.hasImage(FAV_IMAGE)) this.map.removeImage(FAV_IMAGE);
        const heart = favImage(ratio);
        this.map.addImage(FAV_IMAGE, heart.data, { pixelRatio: heart.pixelRatio });
        // cluster badges: dropped, regenerated at the new ratio by 'styleimagemissing'
        for (const id of this.map.listImages()) {
            if (id.startsWith(CLUSTER_IMAGE_PREFIX) || id.startsWith(STOP_IMAGE_PREFIX)) this.map.removeImage(id);
        }
    }

    /** Re-registers the images when the devicePixelRatio changes (zoom, moving to another screen). */
    _watchPixelRatio() {
        const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        mq.addEventListener('change', () => {
            if (this.map?.isStyleLoaded()) this._registerImages();
            this._watchPixelRatio();
        }, { once: true });
    }

    /**
     * Compact attribution stays collapsed on small screens until the user opens it. MapLibre expands it whenever
     * it switches to compact mode (first attribution text, resize), which can happen after load: watch for it.
     */
    _collapseAttribution() {
        const el = this.map.getContainer().querySelector('.maplibregl-ctrl-attrib');
        if (!el) return;
        let userToggled = false;
        el.querySelector('.maplibregl-ctrl-attrib-button')?.addEventListener('click', () => { userToggled = true; }, true);
        const collapse = () => {
            if (userToggled || window.innerWidth > C.COMPACT_ATTRIBUTION_MAX_WIDTH) return;
            if (el.classList.contains('maplibregl-compact-show')) el.classList.remove('maplibregl-compact-show');
        };
        new MutationObserver(collapse).observe(el, { attributes: true, attributeFilter: ['class'] });
        collapse();
    }

    // ------------------------------------------------------------------------------------------ base style, 3D

    _initialBaseStyle() {
        const saved = readStorage(C.STORAGE_BASE_STYLE);
        if (C.BASE_STYLES.includes(saved)) return saved;
        return document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'sombre' : 'plan';
    }

    _wantTerrain() {
        const width = this.map ? this.map.getContainer().clientWidth : window.innerWidth;
        return this._3d && width > C.TERRAIN_MIN_WIDTH;
    }

    /** Full style object: the base style plus everything the controller adds (sources, layers, terrain). */
    _styleObject(name) {
        return buildStyle(name, {
            threeD: this._3d,
            terrain: this._wantTerrain(),
            sources: this._sourceDefs(),
            layers: this._layerDefs(),
        });
    }

    getBaseStyle() { return this._baseStyle; }

    is3D() { return this._3d; }

    /** Switches the base map ('plan' | 'sombre' | 'satellite'), keeping invaders, position, popup and 3D. */
    async setBaseStyle(name) {
        if (!C.BASE_STYLES.includes(name)) throw new Error(`Unknown base style: ${name}`);
        writeStorage(C.STORAGE_BASE_STYLE, name);
        if (name === this._baseStyle) return;
        const token = ++this._styleToken;
        const style = await this._styleObject(name);
        if (token !== this._styleToken) return; // a newer switch superseded this one
        this._baseStyle = name;
        const loaded = new Promise(resolve => this.map.once('style.load', resolve));
        this.map.setStyle(style, { diff: false });
        await loaded;
        this._emit('style', name);
    }

    /** Turns 3D on (pitch 60, 3D buildings, terrain on wide screens) or off. Resolves when the camera has settled. */
    async set3D(enabled) {
        enabled = Boolean(enabled);
        writeStorage(C.STORAGE_3D, enabled ? '1' : '0');
        const changed = enabled !== this._3d;
        this._3d = enabled;
        if (this.map.getLayer(BUILDINGS_3D_LAYER)) {
            this.map.setLayoutProperty(BUILDINGS_3D_LAYER, 'visibility', enabled ? 'visible' : 'none');
        }
        this._syncTerrain();
        if (changed) this._emit('3d', enabled);
        this.map.easeTo({ pitch: enabled ? C.PITCH_3D : 0, bearing: this.map.getBearing() });
        // listen after easeTo: it synchronously ends any running animation, whose 'moveend' must not count
        const moved = new Promise(resolve => this.map.once('moveend', resolve));
        await Promise.race([moved, new Promise(resolve => setTimeout(resolve, 2000))]);
    }

    _syncTerrain() {
        const map = this.map;
        if (!map || !map.isStyleLoaded()) return;
        const want = this._wantTerrain();
        if (want && !map.getTerrain()) {
            if (!map.getSource(TERRAIN_SOURCE_ID)) map.addSource(TERRAIN_SOURCE_ID, terrainSource());
            map.setTerrain({ source: TERRAIN_SOURCE_ID, exaggeration: C.TERRAIN.exaggeration });
        } else if (!want && map.getTerrain()) {
            map.setTerrain(null);
        }
    }

    /** Eases to bearing 0 (pitch unchanged). */
    resetNorth() {
        this.map.easeTo({ bearing: 0, pitch: this.map.getPitch() });
    }

    // ------------------------------------------------------------------------------------------ events API

    _on(kind, callback) {
        this._listeners[kind].add(callback);
        return () => this._listeners[kind].delete(callback);
    }

    _emit(kind, value) {
        for (const cb of [...this._listeners[kind]]) {
            try { cb(value); } catch (err) { console.error(err); }
        }
    }

    /** callback(name) after a base-style switch completed. Returns an unsubscribe function. */
    onStyleChange(callback) { return this._on('style', callback); }

    /** callback(enabled) when 3D is turned on/off. Returns an unsubscribe function. */
    on3DChange(callback) { return this._on('3d', callback); }

    /** {lat, lng, accuracy} of the last geolocation fix, or null. */
    getUserPosition() {
        const p = this.position;
        return p ? { lat: p.lat, lng: p.lng, accuracy: p.accuracy } : null;
    }

    /** callback({lat, lng, accuracy, heading, speed}) on every geolocation fix (heading: degrees, speed: m/s, or null). Returns an unsubscribe function. */
    onPositionChange(callback) { return this._on('position', callback); }

    /**
     * Registers an overlay that lives in the style (so it is rebuilt on every base-style switch):
     * `sources()` -> {id: source}, `layers(slot)` -> layer defs for 'underlay' | 'route' | 'selection' | 'top'.
     * Must be called before init().
     */
    registerOverlay(overlay) { this._overlays.push(overlay); }

    /** Adds a handler for clicks on the empty map; return true to stop the default (closing the popup is done before). */
    addClickHandler(handler) { this._clickHandlers.push(handler); }

    /** callback() after every (re-)render of the invaders (data reloaded, filters changed). */
    onDataChange(callback) { return this._on('data', callback); }

    _overlayLayers(slot) { return this._overlays.flatMap(o => o.layers?.(slot) ?? []); }

    _sourceDefs() {
        return {
            ...Object.assign({}, ...this._overlays.map(o => o.sources?.() ?? {})),
            [POSITION_SOURCE]: { type: 'geojson', data: this._positionData },
            [INVADERS_SOURCE]: {
                type: 'geojson',
                data: this._invadersData,
                cluster: true,
                clusterRadius: C.CLUSTER_RADIUS,
                clusterMaxZoom: C.CLUSTER_MAX_ZOOM,
                // A cluster is dark when any child is "dark" (not claimed by me and obtainable).
                clusterProperties: { dark: ['max', ['get', 'dark']] },
            },
        };
    }

    /**
     * Our layers, bottom to top: accuracy circle, pointer, state glow, invaders, clusters. Everything stays upright
     * when pitched. Clusters are image badges (see styles.js clusterImage) keyed by their "dark" flag and count.
     */
    _layerDefs() {
        const upright = { 'icon-pitch-alignment': 'viewport', 'icon-rotation-alignment': 'viewport' };
        const unclustered = ['!', ['has', 'point_count']];
        return [
            ...this._overlayLayers('underlay'),
            {
                id: LAYERS.accuracyFill, type: 'fill', source: POSITION_SOURCE,
                filter: ['==', ['geometry-type'], 'Polygon'],
                paint: { 'fill-color': NEON.accent, 'fill-opacity': 0.12 },
            },
            {
                id: LAYERS.accuracyLine, type: 'line', source: POSITION_SOURCE,
                filter: ['==', ['geometry-type'], 'Polygon'],
                paint: { 'line-color': NEON.accent, 'line-width': 2, 'line-opacity': 0.85 },
            },
            ...this._overlayLayers('route'),
            {
                id: LAYERS.pointer, type: 'symbol', source: POSITION_SOURCE,
                filter: ['==', ['geometry-type'], 'Point'],
                layout: { 'icon-image': POINTER_IMAGE, 'icon-allow-overlap': true, 'icon-ignore-placement': true, ...upright },
            },
            {
                // Neon halo in the colour of the invader's state, under its icon.
                id: LAYERS.glow, type: 'circle', source: INVADERS_SOURCE,
                filter: unclustered,
                paint: {
                    'circle-radius': C.ICON_SIZE / 2 + 1,
                    'circle-color': ['match', ['get', 'state'],
                        1, NEON.missing, 2, NEON.destroyed, 3, NEON.damaged, NEON.ok],
                    // stronger behind the invaders still to flash (black icons, which a dark base map swallows)
                    'circle-opacity': ['case', ['get', 'claimed'], 0.45, 0.9],
                    'circle-blur': ['case', ['get', 'claimed'], 0.75, 0.55],
                    'circle-pitch-alignment': 'viewport',
                },
            },
            ...this._overlayLayers('selection'),
            {
                id: LAYERS.invaders, type: 'symbol', source: INVADERS_SOURCE,
                filter: unclustered,
                layout: { 'icon-image': ['get', 'icon'], 'icon-allow-overlap': true, 'icon-ignore-placement': true, ...upright },
            },
            {
                // Neon-pink heart on the top-left corner of the favourites (route stop numbers use the top-right one).
                id: LAYERS.favorites, type: 'symbol', source: INVADERS_SOURCE,
                filter: ['all', unclustered, ['==', ['get', 'fav'], 1]],
                layout: {
                    'icon-image': FAV_IMAGE,
                    'icon-offset': [-(C.ICON_SIZE / 2 - 3), -(C.ICON_SIZE / 2 - 3)],
                    'icon-allow-overlap': true,
                    'icon-ignore-placement': true,
                    ...upright,
                },
            },
            {
                id: LAYERS.clusters, type: 'symbol', source: INVADERS_SOURCE,
                filter: ['has', 'point_count'],
                layout: {
                    'icon-image': CLUSTER_IMAGE_EXPR,
                    'icon-allow-overlap': true,
                    'icon-ignore-placement': true,
                    // "to flash" clusters drawn above the "done" ones
                    'symbol-sort-key': ['get', 'dark'],
                    ...upright,
                },
            },
            ...this._overlayLayers('top'),
        ];
    }

    _bindMapEvents() {
        const map = this.map;
        map.on('click', e => this._onClick(e));
        // Like markercluster: a popup closes when its invader gets clustered (checked once the new zoom rendered).
        map.on('zoomend', () => { this._checkPopupClustered = true; });
        map.on('idle', () => {
            if (!this._checkPopupClustered) return;
            this._checkPopupClustered = false;
            const entry = this._popup;
            if (entry && this.map.getBounds().contains([entry.lng, entry.lat])
                && !this.renderedInvaderIds().includes(entry.invaderId)) {
                this.closePopup();
            }
        });
        for (const layer of [LAYERS.invaders, LAYERS.clusters]) {
            map.on('mouseenter', layer, () => { map.getCanvas().style.cursor = 'pointer'; });
            map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; });
        }
    }

    _onClick(e) {
        if (this.addGesture?.isSuppressed()) return;
        const [hit] = this.map.queryRenderedFeatures(e.point, { layers: [LAYERS.invaders, LAYERS.clusters] });
        if (!hit) {
            const hadPopup = Boolean(this._popup);
            this.closePopup();
            for (const handler of this._clickHandlers) if (handler(e, { hadPopup })) break;
        } else if (hit.layer.id === LAYERS.clusters) {
            this._expandCluster(hit);
        } else {
            const invader = this.getInvaderByDbId(hit.properties.id);
            if (invader) this.openPopup(invader);
        }
    }

    async _expandCluster(feature) {
        const source = this.map.getSource(INVADERS_SOURCE);
        const zoom = await source.getClusterExpansionZoom(feature.properties.cluster_id);
        this.map.easeTo({ center: feature.geometry.coordinates, zoom: Math.min(zoom, C.MAX_ZOOM) });
    }

    /** "Add an invader" at that position (right-click / long-press). */
    startAdd(lat, lng) {
        this.closePopup();
        return openAddDialog(this.ctx, lat, lng);
    }

    // ------------------------------------------------------------------------------------------ data

    /** Reloads /api/map and re-renders the map, keeping the active filters. */
    async refresh() {
        this.data = await this.api.getMapData();
        this.favorites = new Set(this.data.favorites ?? []);
        this._render();
    }

    hasInvader(invader) {
        return invader.users.some(u => u.id === this.currentUser.id);
    }

    isFavorite(invader) {
        return this.favorites.has(invader.id);
    }

    /**
     * Adds / removes the invader from my favourites: optimistic (the heart badge, popup and fiche update at once),
     * rolled back with an error toast when the server refuses. Resolves to the resulting state.
     */
    async toggleFavorite(invader) {
        const id = invader.id;
        const was = this.favorites.has(id);
        const set = on => {
            if (on) this.favorites.add(id); else this.favorites.delete(id);
            this._render();
        };
        set(!was);
        try {
            const res = await this.api.toggleFavorite(id);
            if (typeof res?.favorite !== 'boolean') throw new Error(res?.error ?? 'favorite');
            if (res.favorite !== !was) set(res.favorite);
        } catch (err) {
            console.error(err);
            set(was);
            toast('Impossible de modifier les favoris', { variant: 'error' });
        }
        return this.favorites.has(id);
    }

    /** Popup "Marquer / Ne plus marquer": toggles my mark on the invader, then reloads the data (score included). */
    async toggleClaim(invader) {
        try {
            const res = await this.api.claimInvader(invader.lat, invader.lng);
            if (res?.error) throw new Error(res.error);
        } catch (err) {
            console.error(err);
            toast('Impossible de modifier le marquage', { variant: 'error' });
        }
        await this.refresh();
    }

    getInvaderByPos(lat, lng) {
        return this.data.invaders.find(i => i.lat === lat && i.lng === lng) ?? null;
    }

    getInvaderById(city, invId) {
        return this.data.invaders.find(i => i.city === city && i.inv_id === invId) ?? null;
    }

    getInvaderByDbId(id) {
        return this.data.invaders.find(i => i.id === id) ?? null;
    }

    /** Same semantics as before: OR inside the claim / state groups, AND across groups; Favoris = favourites only. */
    _matchesFilters(invader, f) {
        const noClaimFilter = !CLAIM_FILTERS.some(x => f.includes(x));
        const noStateFilter = !STATE_FILTERS.some(x => f.includes(x));
        const claim = noClaimFilter || f.includes(this.hasInvader(invader) ? 'claimed' : 'unclaimed');
        const stateKey = STATE_FILTER[invader.state];
        const state = stateKey !== undefined && (noStateFilter || f.includes(stateKey));
        const favorite = !f.includes('favorite') || this.isFavorite(invader);
        return claim && state && favorite;
    }

    _feature(invader) {
        const claimed = this.hasInvader(invader);
        return {
            type: 'Feature',
            id: invader.id,
            geometry: { type: 'Point', coordinates: [invader.lng, invader.lat] },
            properties: {
                id: invader.id,
                state: invader.state,
                claimed,
                fav: this.isFavorite(invader) ? 1 : 0,
                icon: iconFile(invader.state, claimed),
                // Makes its cluster dark: not claimed by me and obtainable (not introuvable/détruit).
                dark: !claimed && invader.state != 1 && invader.state != 2 ? 1 : 0,
            },
        };
    }

    _render() {
        this.filtered = this.data.invaders.filter(i => this._matchesFilters(i, this.filters));
        this._invadersData = { type: 'FeatureCollection', features: this.filtered.map(i => this._feature(i)) };
        this.map.getSource(INVADERS_SOURCE).setData(this._invadersData);
        this._updateCount();
        this._syncPopup();
        this._emit('data');
    }

    _updateCount() {
        const el = document.getElementById('invaders-count');
        if (!el) return;
        const mine = this.data.invaders.filter(i => this.hasInvader(i)).length;
        el.textContent = `(${mine}/${this.data.invaders.length})`;
    }

    /** Active filter values ('claimed', 'unclaimed', 'active', 'damaged', 'broken', 'inexistent', 'favorite'). */
    getFilters() { return [...this.filters]; }

    /** Replaces the active filters and re-renders (refresh() keeps them). */
    setFilters(values) {
        this.filters = [...values];
        this._render();
        this._emit('filters', this.getFilters());
    }

    /** callback(values) when the filters change. Returns an unsubscribe function. */
    onFiltersChange(callback) { return this._on('filters', callback); }

    // ------------------------------------------------------------------------------------------ popup

    _popupContent(invader) {
        const number = this.data.invaders.indexOf(invader) + 1; // position in the database, not the invader id
        const claimed = this.hasInvader(invader);
        const root = document.createElement('div');
        root.className = 'vm-popup';

        const frame = document.createElement('div');
        frame.className = 'vm-popup-media';
        const img = document.createElement('img');
        img.className = 'invader-img';
        img.setAttribute('src', '');
        img.alt = `Photo de ${formatInvaderName(invader)}`;
        img.decoding = 'async';
        img.addEventListener('load', () => frame.classList.add('has-image'));
        frame.append(img);

        const head = document.createElement('div');
        head.className = 'vm-popup-head';
        const nameBtn = document.createElement('button');
        nameBtn.type = 'button';
        nameBtn.className = 'name-change-btn vm-focusable';
        nameBtn.title = "Modifier l'identifiant";
        const name = document.createElement('strong');
        name.className = 'name-change vm-mono';
        name.textContent = formatInvaderName(invader);
        const num = document.createElement('span');
        num.className = 'invader-number vm-mono';
        num.textContent = `#${number}`;
        const pen = document.createElement('span');
        pen.className = 'vm-popup-edit';
        pen.setAttribute('aria-hidden', 'true');
        pen.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor"><path d="M11 2h2v1h1v2h-1v1h-1V5h-1V4h-1V3h1zM9 4h1v1h1v1h1v1h-1v1h-1v1H9v1H8v1H7v1H6v1H3v-3h1V9h1V8h1V7h1V6h1V5h1z"/></svg>';
        nameBtn.append(name, ' ', num, pen);
        nameBtn.onclick = () => openRenameDialog(this.ctx, invader);
        const quick = document.createElement('div');
        quick.className = 'vm-popup-quick';
        const favorite = this.isFavorite(invader);
        const favBtn = this._quickButton('vm-popup-fav', favorite, favorite ? 'Retirer des favoris' : 'Ajouter aux favoris', favorite ? QUICK_ICON.heartOn : QUICK_ICON.heart);
        favBtn.onclick = e => { e.stopPropagation(); favBtn.disabled = true; this.toggleFavorite(invader); };
        const markBtn = this._quickButton('vm-popup-mark', claimed, claimed ? 'Ne plus marquer' : 'Marquer', claimed ? QUICK_ICON.check : QUICK_ICON.invader);
        markBtn.onclick = e => { e.stopPropagation(); markBtn.disabled = true; this.toggleClaim(invader); };
        quick.append(favBtn, markBtn);
        head.append(nameBtn, quick);

        const badges = document.createElement('div');
        badges.className = 'vm-popup-badges';
        const state = document.createElement('span');
        state.className = `vm-badge vm-tone-${STATE_TONE[invader.state] ?? 'damaged'}`;
        state.textContent = stateLabel(invader.state);
        const mine = document.createElement('span');
        mine.className = `vm-badge ${claimed ? 'vm-tone-accent' : 'vm-tone-primary'}`;
        mine.textContent = claimed ? 'Marqué' : 'Non marqué';
        badges.append(state, mine);

        const infoBtn = document.createElement('button');
        infoBtn.type = 'button';
        infoBtn.className = 'vm-btn vm-btn-primary vm-popup-info';
        infoBtn.innerHTML = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="currentColor"><path d="M7 3h2v2H7zM6 7h3v5h1v1H6v-1h1V8H6z"/></svg>';
        infoBtn.append('Informations');
        infoBtn.onclick = () => openInvaderSheet(this.ctx, invader);

        const extras = this.popupActions.map(provide => provide(invader)).filter(Boolean);
        root.append(frame, head, badges, infoBtn, ...extras);
        this._fillPopupImage(invader, img);
        return root;
    }

    /** Small icon toggle of the popup head (~32px visible, 44px hit area): aria-pressed = on. */
    _quickButton(className, on, label, icon) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `vm-popup-quick-btn ${className} vm-focusable`;
        btn.setAttribute('aria-pressed', String(on));
        btn.setAttribute('aria-label', label);
        btn.title = label;
        btn.innerHTML = icon;
        return btn;
    }

    async _fillPopupImage(invader, img) {
        if (!invader.city || invader.inv_id == null) return;
        const key = `${invader.city}_${invader.inv_id}`;
        let src = this._images.get(key);
        if (!src) {
            try {
                src = (await this.api.getInvaderImage(invader.city, invader.inv_id)).img;
            } catch (err) {
                console.error(err);
                return;
            }
            if (src) this._images.set(key, src);
        }
        if (src) img.setAttribute('src', src);
    }

    /** Opens the popup of a displayed invader (any previous popup is closed). */
    openPopup(invader) {
        this.closePopup();
        const popup = new maplibregl.Popup({
            closeOnClick: false, // handled by our click handler (a click on another icon switches popups)
            focusAfterOpen: false,
            maxWidth: '280px',
            offset: C.ICON_SIZE / 2 + 2,
            className: 'invader-popup',
        })
            .setLngLat([invader.lng, invader.lat])
            .setDOMContent(this._popupContent(invader))
            .addTo(this.map);
        const entry = { popup, invaderId: invader.id, lat: invader.lat, lng: invader.lng };
        popup.on('close', () => { if (this._popup === entry) this._popup = null; });
        this._popup = entry;
        requestAnimationFrame(() => { if (this._popup === entry) this._keepPopupInView(entry); });
    }

    /**
     * Free area of the map, in px from each edge, once the floating UI (top bar, bottom bar, control column)
     * is taken off. Used as camera padding and to keep popups out from under the panels.
     */
    overlayPadding(margin = 12) {
        const { innerWidth: w, innerHeight: h } = window;
        const rect = id => document.getElementById(id)?.getBoundingClientRect();
        const top = rect('map-topbar'), bottom = rect('map-bottom-bar'), controls = rect('map-controls');
        const pad = {
            top: (top ? top.bottom : 0) + margin,
            bottom: (bottom ? h - bottom.top : 0) + margin,
            left: margin,
            right: (controls && controls.width ? w - controls.left : 0) + margin,
        };
        // floating panels of the extras: the route tray and the street-photo viewer (bottom sheets on phones,
        // left-hand panels on desktop)
        for (const id of ['route-tray', 'streetview']) {
            const el = document.getElementById(id);
            const r = el && !el.hidden ? el.getBoundingClientRect() : null;
            if (!r || !r.width) continue;
            if (r.width > w * 0.6) pad.bottom = Math.max(pad.bottom, h - r.top + margin);
            else pad.left = Math.max(pad.left, r.right + margin);
        }
        // never leave less than half of the map
        const clamp = (a, b, size) => {
            const over = a + b - size / 2;
            return over > 0 ? [a - over / 2, b - over / 2].map(v => Math.max(0, v)) : [a, b];
        };
        [pad.top, pad.bottom] = clamp(pad.top, pad.bottom, h);
        [pad.left, pad.right] = clamp(pad.left, pad.right, w);
        return pad;
    }

    /**
     * Width (px) of the right-hand side panel docked over the map (0 when none). The camera padding follows, so
     * centring, flyTo and popups use the part of the map that is still visible. Animated unless reduced motion.
     */
    setDock(px) {
        px = Math.max(0, Math.round(px));
        if (px === this._dock) return;
        this._dock = px;
        if (!this.map) return;
        const padding = { ...this.map.getPadding(), right: px };
        if (prefersReducedMotion()) this.map.setPadding(padding);
        else this.map.easeTo({ padding, duration: 250 });
    }

    /** Re-checks that the open popup is clear of the floating UI (after a panel opened or changed size). */
    nudgePopup() {
        const entry = this._popup;
        if (entry) requestAnimationFrame(() => { if (this._popup === entry) this._keepPopupInView(entry); });
    }

    /** Pans the map so the open popup is not hidden under the top bar, the bottom bar or the control column. */
    _keepPopupInView(entry) {
        const el = entry.popup.getElement();
        if (!el) return;
        if (this.map.isMoving()) { // a pan now would cancel the running camera animation (e.g. the 2D/3D pitch)
            this.map.once('moveend', () => this.nudgePopup());
            return;
        }
        const r = el.getBoundingClientRect();
        const pad = this.overlayPadding(8);
        const { innerWidth: w, innerHeight: h } = window;
        let dx = 0, dy = 0;
        if (r.top < pad.top) dy = r.top - pad.top;
        else if (r.bottom > h - pad.bottom) dy = Math.min(r.bottom - (h - pad.bottom), r.top - pad.top);
        if (r.left < pad.left) dx = r.left - pad.left;
        else if (r.right > w - pad.right) dx = Math.min(r.right - (w - pad.right), r.left - pad.left);
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        this.map.panBy([dx, dy], { duration: prefersReducedMotion() ? 0 : 250 });
    }

    /** Search: flies to an invader (clearing the filters if they hide it) and opens its popup. */
    async focusInvader(invader) {
        invader = this.getInvaderByDbId(invader.id) ?? invader; // the data may have been reloaded meanwhile
        if (!this.filtered.includes(invader)) this.setFilters([]);
        this.closePopup();
        const map = this.map;
        const zoom = Math.max(map.getZoom(), C.CLUSTER_MAX_ZOOM + 1);
        const moved = new Promise(resolve => map.once('moveend', resolve));
        map.flyTo({ center: [invader.lng, invader.lat], zoom, essential: true, ...(prefersReducedMotion() ? { duration: 0 } : {}) });
        await Promise.race([moved, new Promise(resolve => setTimeout(resolve, 5000))]);
        await this.waitIdle();
        await this.revealInvader(invader);
    }

    closePopup() {
        const entry = this._popup;
        this._popup = null;
        entry?.popup.remove();
    }

    /** After a data reload: refresh the open popup, or close it if its invader is gone, moved or filtered out. */
    _syncPopup() {
        const entry = this._popup;
        if (!entry) return;
        const invader = this.filtered.find(i => i.id === entry.invaderId);
        if (!invader || invader.lat !== entry.lat || invader.lng !== entry.lng) {
            this.closePopup();
        } else {
            entry.popup.setDOMContent(this._popupContent(invader));
        }
    }

    /**
     * Makes an invader visible (unclustered, in view) like a click on its cluster would, then opens its popup.
     * @param {number} [zoom] zoom to jump to (default: stay, or the first unclustered zoom when needed)
     */
    async revealInvader(invader, zoom) {
        const visible = this._queryViewport(LAYERS.invaders)
            .some(f => f.properties.id === invader.id);
        if (zoom !== undefined || !visible) {
            this.map.jumpTo({
                center: [invader.lng, invader.lat],
                zoom: zoom ?? Math.max(this.map.getZoom(), C.CLUSTER_MAX_ZOOM + 1),
            });
            await this.waitIdle();
        }
        this.openPopup(invader);
    }

    /** Deep link: jump to the invader at (lat, lng) and open its popup. Returns false if there is none. */
    async showInvaderAt(lat, lng) {
        const invader = this.filtered.find(i => i.lat === lat && i.lng === lng);
        if (!invader) return false;
        await this.revealInvader(invader, C.INVADER_ZOOM);
        return true;
    }

    // ------------------------------------------------------------------------------------------ geolocation

    _initGeolocation() {
        if (!navigator.geolocation) {
            this._onGeolocError({ code: 0, message: 'Geolocation API unavailable' });
            return;
        }
        navigator.geolocation.watchPosition(pos => this._onPosition(pos), err => this._onGeolocError(err));
    }

    _onPosition(pos) {
        this.geoLoc = true;
        this._setLocationAvailable(true);

        const { latitude: lat, longitude: lng, accuracy } = pos.coords;
        this.position = { lat, lng, accuracy };
        this._accuracyRing = circleRing(lat, lng, accuracy, C.ACCURACY_CIRCLE.steps);
        this._positionData = {
            type: 'FeatureCollection',
            features: [
                { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [this._accuracyRing] } },
                { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [lng, lat] } },
            ],
        };
        this.map.getSource(POSITION_SOURCE).setData(this._positionData);
        this._emit('position', {
            lat, lng, accuracy,
            heading: Number.isFinite(pos.coords.heading) ? pos.coords.heading : null,
            speed: Number.isFinite(pos.coords.speed) ? pos.coords.speed : null,
        });

        if (!this._fittedToPosition && this.fitToPosition) {
            this._fittedToPosition = true;
            this.centerToPosition();
        }
    }

    _onGeolocError(err) {
        this.geoLoc = false;
        this._setLocationAvailable(false);

        if (err.code === 1) {
            console.error('Géolocalisation non acceptée.');
        } else {
            console.error(err);
        }
    }

    /**
     * Enables "Centrer", or disables it and explains why: the "Localisation impossible." tip shows on hover, focus
     * and tap of its container (a disabled button gets no events), and is announced through aria-describedby.
     */
    _setLocationAvailable(available) {
        const btn = this.centerBtn, box = this.centerBtnContainer, tip = this.centerTip;
        btn.disabled = !available;
        box.classList.toggle('is-unavailable', !available);
        if (available) {
            box.removeAttribute('tabindex');
            box.removeAttribute('aria-describedby');
            if (tip) tip.hidden = true;
            return;
        }
        if (!tip) return;
        box.tabIndex = 0;
        box.setAttribute('aria-describedby', tip.id);
        if (box.dataset.tipBound) return;
        box.dataset.tipBound = '1';
        let timer = null;
        const show = autoHide => {
            if (!btn.disabled) return;
            tip.hidden = false;
            clearTimeout(timer);
            if (autoHide) timer = setTimeout(() => { tip.hidden = true; }, 3000);
        };
        const hide = () => { clearTimeout(timer); tip.hidden = true; };
        box.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') show(false); });
        box.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') hide(); });
        box.addEventListener('focus', () => show(false));
        box.addEventListener('blur', hide);
        box.addEventListener('click', () => show(true));
        document.addEventListener('keydown', e => { if (e.key === 'Escape') hide(); });
    }

    /** "Centrer": fit the accuracy circle. */
    centerToPosition() {
        if (!this.geoLoc || !this._accuracyRing) return;
        const camera = this.map.cameraForBounds(ringBounds(this._accuracyRing), { maxZoom: C.GEOLOC_FIT_MAX_ZOOM });
        if (!camera) return;
        // Like Leaflet: animate short moves only (target in view, small zoom change), jump otherwise.
        const short = Math.abs(camera.zoom - this.map.getZoom()) <= C.ANIMATE_MAX_ZOOM_DELTA
            && this.map.getBounds().contains(camera.center);
        if (short) {
            this.map.easeTo({ ...camera, bearing: this.map.getBearing() });
        } else {
            this.map.jumpTo({ ...camera, bearing: this.map.getBearing() });
        }
    }

    // ------------------------------------------------------------------------------------------ helpers

    /** Resolves on the next 'idle' (rendering settled, sources loaded, not moving), or after 10s at most. */
    waitIdle() {
        return new Promise(resolve => {
            const timer = setTimeout(resolve, 10000);
            const done = () => { clearTimeout(timer); resolve(); };
            const check = () => {
                if (this.map.isMoving() || !this.map.isSourceLoaded(INVADERS_SOURCE)) {
                    this.map.once('idle', check);
                } else {
                    done();
                }
            };
            this.map.once('idle', check);
            this.map.triggerRepaint();
        });
    }

    /**
     * Rendered features of a layer over the whole viewport. On the globe a large query box (and the parameterless
     * query) misses features, so the viewport is scanned in 300px tiles (a feature may repeat: callers dedupe).
     */
    _queryViewport(layer) {
        const { clientWidth: w, clientHeight: h } = this.map.getCanvas();
        const step = 300;
        const found = [];
        for (let x = 0; x < w; x += step) {
            for (let y = 0; y < h; y += step) {
                found.push(...this.map.queryRenderedFeatures(
                    [[x, y], [Math.min(x + step, w), Math.min(y + step, h)]], { layers: [layer] }));
            }
        }
        return found;
    }

    /** Clusters rendered in the viewport, one entry per cluster. */
    renderedClusters() {
        const seen = new Map();
        for (const f of this._queryViewport(LAYERS.clusters)) {
            seen.set(f.properties.cluster_id, { count: f.properties.point_count, dark: f.properties.dark === 1 });
        }
        return [...seen.values()];
    }

    /** Ids of the invaders drawn (unclustered) in the viewport. */
    renderedInvaderIds() {
        return [...new Set(this._queryViewport(LAYERS.invaders).map(f => f.properties.id))];
    }
}
