// Street-level photos from Panoramax (open, keyless, mostly France).
//  - Coverage: the public vector tiles of the federated meta-catalog (sequences = lines, pictures = points), declared
//    through VaderMap.registerOverlay() so they survive base-style switches and 3D.
//  - Tap on or near the coverage (and not on an invader): STAC /api/search?place_position finds the nearest picture,
//    shown in the official @panoramax/web-viewer (pnx-photo-viewer, lazy-loaded from jsDelivr, pinned + SRI):
//    a bottom sheet on phones, a left panel on desktop. A small cone on the map shows the shooting direction.
// Construct before VaderMap.init(), then call attach().
import { toast } from '../ui/modals.js';

export const PANORAMAX_API = 'https://api.panoramax.xyz/api';
const EXPLORE_URL = 'https://explore.panoramax.fr/';
const VIEWER_SRC = 'https://cdn.jsdelivr.net/npm/@panoramax/web-viewer@5.3.1/build/cjs/index_photoviewer.js';
const VIEWER_SRI = 'sha384-6GBrV7r6k9VijVwaitn9LGT1XBTJv8D+S5GFykWWl/tR6TfEXzRK9sf4dd0lTOHG';
const SOURCE = 'panoramax';
export const PANO_LAYERS = { sequences: 'pano-sequences', pictures: 'pano-pictures' };
/** Sequences are only drawn from this zoom (tiles are heavy in dense cities). */
const MIN_ZOOM = 11;
const COVERAGE_COLOR = '#3d94ff';
const SWIPE_CLOSE_PX = 90;

let viewerLib = null;

/** Loads the photo viewer once (module script: its top-level names stay out of the page; the bundle is CommonJS). */
function loadViewerLib() {
    viewerLib ??= new Promise((resolve, reject) => {
        if (customElements.get('pnx-photo-viewer')) { resolve(); return; }
        const hadExports = 'exports' in window;
        if (!hadExports) window.exports = {};
        const script = document.createElement('script');
        script.type = 'module';
        script.src = VIEWER_SRC;
        script.integrity = VIEWER_SRI;
        script.crossOrigin = 'anonymous';
        const done = fn => arg => {
            if (!hadExports) delete window.exports;
            if (fn === reject) viewerLib = null;
            fn(arg);
        };
        script.onload = done(resolve);
        script.onerror = done(reject);
        document.head.append(script);
    });
    return viewerLib;
}

function distanceMeters(a, b) {
    const rad = Math.PI / 180;
    const dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
    return 12742000 * Math.asin(Math.sqrt(h));
}

function formatDate(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
}

function prefersReducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const CONE_SVG = '<svg viewBox="-40 -40 80 80" width="80" height="80" aria-hidden="true">'
    + '<defs><radialGradient id="vm-cone-g" cx="0" cy="0" r="40" gradientUnits="userSpaceOnUse">'
    + '<stop offset="0" stop-color="#22e5ff" stop-opacity=".85"/><stop offset="1" stop-color="#22e5ff" stop-opacity="0"/></radialGradient></defs>'
    + '<path d="M0 0 L-19 -34.5 A39 39 0 0 1 19 -34.5 Z" fill="url(#vm-cone-g)"/>'
    + '<circle r="6.5" fill="#22e5ff" stroke="#fff" stroke-width="2.5"/></svg>';

export class StreetView {
    /** @param {import('./vadermap.js').VaderMap} vaderMap */
    constructor(vaderMap) {
        this.vm = vaderMap;
        this.enabled = false;
        this.current = null;      // STAC feature of the picture shown
        this._listeners = new Set();
        this._abort = null;
        this._lastHint = 0;
        this._openToken = 0;
        vaderMap.registerOverlay({
            sources: () => ({
                [SOURCE]: {
                    type: 'vector', tiles: [`${PANORAMAX_API}/map/{z}/{x}/{y}.mvt`], minzoom: 0, maxzoom: 15,
                    attribution: 'Photos de rue © <a href="https://panoramax.fr" target="_blank" rel="noopener">Panoramax</a>',
                },
            }),
            layers: slot => (slot === 'underlay' ? this._layers() : []),
        });
        vaderMap.addClickHandler((e, ctx) => this._onMapClick(e, ctx));
    }

    _layers() {
        const layout = { visibility: this.enabled ? 'visible' : 'none' };
        return [
            {
                id: PANO_LAYERS.sequences, type: 'line', source: SOURCE, 'source-layer': 'sequences', minzoom: MIN_ZOOM,
                layout: { ...layout, 'line-cap': 'round', 'line-join': 'round' },
                paint: {
                    'line-color': COVERAGE_COLOR,
                    'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1, 15, 2.5, 18, 3.5],
                    'line-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0.35, 15, 0.6],
                },
            },
            {
                id: PANO_LAYERS.pictures, type: 'circle', source: SOURCE, 'source-layer': 'pictures', minzoom: 16,
                layout,
                paint: {
                    'circle-color': COVERAGE_COLOR,
                    'circle-radius': ['interpolate', ['linear'], ['zoom'], 16, 1.6, 19, 3.2],
                    'circle-opacity': ['interpolate', ['linear'], ['zoom'], 16, 0, 17, 0.42],
                    'circle-stroke-color': '#ffffff',
                    'circle-stroke-width': 0.8,
                    'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 16, 0, 17, 0.35],
                },
            },
        ];
    }

    // ------------------------------------------------------------------------------------------ state

    onChange(callback) {
        this._listeners.add(callback);
        return () => this._listeners.delete(callback);
    }

    get isOpen() { return Boolean(this.panel && !this.panel.hidden); }

    setEnabled(on) {
        on = Boolean(on);
        if (on === this.enabled) return;
        this.enabled = on;
        const map = this.vm.map;
        for (const id of Object.values(PANO_LAYERS)) {
            if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
        }
        if (!on) this.close();
        else if (map.getZoom() < MIN_ZOOM) toast('Zoomez pour afficher les photos de rue.', { variant: 'info' });
        else toast('Touchez une ligne bleue pour voir la photo.', { variant: 'info' });
        for (const cb of [...this._listeners]) cb(this);
    }

    toggle() { this.setEnabled(!this.enabled); }

    // ------------------------------------------------------------------------------------------ DOM

    /** Binds the viewer markup of map.html and the map events. Call after VaderMap.init(). */
    attach() {
        const $ = id => document.getElementById(id);
        this.panel = $('streetview');
        this.stage = $('streetview-stage');
        this.status = $('streetview-status');
        this.meta = $('streetview-meta');
        this.link = $('streetview-link');
        this.panel.hidden = true;
        $('streetview-close').addEventListener('click', () => this.close());
        document.addEventListener('keydown', e => {
            if (e.key === 'Escape' && this.isOpen && !document.querySelector('.vm-dialog')) this.close();
        });
        this._bindSwipe($('streetview-head'), $('streetview-grab'));
        const map = this.vm.map;
        for (const id of Object.values(PANO_LAYERS)) {
            map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; });
            map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
        }
        window.addEventListener('resize', () => this._syncOffset());
    }

    /** Swipe down on the header / grabber closes the sheet (phones). */
    _bindSwipe(...handles) {
        let startY = null, dy = 0;
        const reset = () => { this.panel.style.transform = ''; this.panel.style.transition = ''; };
        for (const h of handles) {
            h.addEventListener('pointerdown', e => {
                if (e.target.closest('a, button')) return;
                startY = e.clientY;
                dy = 0;
                h.setPointerCapture(e.pointerId);
                this.panel.style.transition = 'none';
            });
            h.addEventListener('pointermove', e => {
                if (startY === null) return;
                dy = Math.max(0, e.clientY - startY);
                this.panel.style.transform = `translateY(${dy}px)`;
            });
            const end = () => {
                if (startY === null) return;
                const close = dy > SWIPE_CLOSE_PX;
                startY = null;
                if (close) { this.close(); reset(); } else reset();
            };
            h.addEventListener('pointerup', end);
            h.addEventListener('pointercancel', end);
        }
    }

    _syncOffset() {
        const root = document.documentElement;
        const r = this.isOpen ? this.panel.getBoundingClientRect() : null;
        const desktop = window.innerWidth > 640;
        document.body.classList.toggle('vm-sv-open', this.isOpen);
        root.style.setProperty('--map-pano-offset', r && desktop ? `${Math.round(r.height + 12)}px` : '0px');
    }

    // ------------------------------------------------------------------------------------------ tap

    _onMapClick(e, { hadPopup }) {
        if (!this.enabled) return false;
        const map = this.vm.map;
        if (map.getZoom() < MIN_ZOOM) return false;
        const r = 22;
        const { x, y } = e.point;
        const near = map.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers: Object.values(PANO_LAYERS) });
        if (near.length) {
            this.openNear(e.lngLat);
            return true;
        }
        if (!hadPopup && Date.now() - this._lastHint > 8000) {
            this._lastHint = Date.now();
            toast('Aucune photo à proximité.', { variant: 'info' });
        }
        return false;
    }

    /** Looks for the picture nearest to `lngLat` and opens it. */
    async openNear(lngLat) {
        this._abort?.abort();
        const abort = this._abort = new AbortController();
        const token = ++this._openToken;
        const map = this.vm.map;
        const mpp = 78271.517 * Math.cos(lngLat.lat * Math.PI / 180) / 2 ** map.getZoom();
        const radius = Math.min(150, Math.max(10, Math.round(mpp * 30)));
        const ping = this._ping(lngLat);
        try {
            const url = `${PANORAMAX_API}/search?place_position=${lngLat.lng},${lngLat.lat}&place_distance=0-${radius}&limit=8`;
            const response = await fetch(url, { signal: abort.signal, headers: { Accept: 'application/geo+json' } });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const { features = [] } = await response.json();
            if (token !== this._openToken) return;
            const here = [lngLat.lng, lngLat.lat];
            features.sort((a, b) => distanceMeters(here, a.geometry.coordinates) - distanceMeters(here, b.geometry.coordinates));
            if (!features.length) {
                toast('Aucune photo à proximité.', { variant: 'info' });
                return;
            }
            await this.show(features[0]);
        } catch (err) {
            if (err.name === 'AbortError') return;
            console.error(err);
            toast('Photos de rue indisponibles pour le moment.', { variant: 'error' });
        } finally {
            ping.remove();
        }
    }

    _ping(lngLat) {
        const node = document.createElement('div');
        node.className = 'vm-sv-ping';
        return new maplibregl.Marker({ element: node }).setLngLat(lngLat).addTo(this.vm.map);
    }

    // ------------------------------------------------------------------------------------------ viewer

    /** Opens the viewer on a STAC picture feature. */
    async show(feature) {
        const token = ++this._openToken;
        this.vm.closePopup();
        this.current = feature;
        this.panel.hidden = false;
        this._renderMeta(feature);
        this._placeCone(feature);
        this.stage.querySelector('pnx-photo-viewer, img')?.remove();
        this.status.textContent = 'Chargement de la photo…';
        this.status.hidden = false;
        requestAnimationFrame(() => { this._syncOffset(); this._keepVisible(feature.geometry.coordinates); });

        try {
            await loadViewerLib();
            if (token !== this._openToken) return;
            const viewer = document.createElement('pnx-photo-viewer');
            viewer.setAttribute('endpoint', PANORAMAX_API);
            viewer.setAttribute('picture', feature.id);
            viewer.setAttribute('url-parameters', 'false');
            viewer.className = 'vm-sv-viewer';
            this.stage.append(viewer);
            this.status.hidden = true;
            viewer.oncePSVReady?.()?.then(() => {
                viewer.bottomDrawer?.setAttribute('openness', 'closed'); // details stay one swipe away, the photo gets the room
                viewer.psv?.addEventListener('picture-loaded', ev => this._onPictureLoaded(ev.detail?.picId));
            }).catch?.(() => {});
        } catch (err) {
            console.error(err);
            if (token !== this._openToken) return;
            this._fallbackImage(feature);
        }
    }

    /** Plain HD/SD image when the viewer library cannot be loaded. */
    _fallbackImage(feature) {
        const href = feature.assets?.sd?.href ?? feature.assets?.hd?.href;
        if (!href) { this.status.textContent = 'Photo indisponible.'; return; }
        const img = document.createElement('img');
        img.className = 'vm-sv-fallback';
        img.alt = 'Photo de rue';
        img.src = href;
        img.addEventListener('load', () => { this.status.hidden = true; });
        this.stage.append(img);
    }

    async _onPictureLoaded(picId) {
        if (!picId || !this.isOpen || picId === this.current?.id) return;
        const token = this._openToken;
        try {
            const response = await fetch(`${PANORAMAX_API}/search?ids=${encodeURIComponent(picId)}&limit=1`);
            const { features = [] } = await response.json();
            if (token !== this._openToken || !features[0]) return;
            this.current = features[0];
            this._renderMeta(features[0]);
            this._placeCone(features[0]);
        } catch { /* the viewer keeps working, only the caption is stale */ }
    }

    _renderMeta(feature) {
        const p = feature.properties ?? {};
        const parts = [formatDate(p.datetimetz ?? p.datetime), p['geovisio:producer'], p.license].filter(Boolean);
        this.meta.textContent = parts.join(' · ');
        this.meta.title = parts.join(' · ');
        const [lng, lat] = feature.geometry.coordinates;
        this.link.href = `${EXPLORE_URL}#focus=pic&pic=${encodeURIComponent(feature.id)}&map=18/${lat.toFixed(6)}/${lng.toFixed(6)}`;
    }

    _placeCone(feature) {
        const azimuth = Number(feature.properties?.['view:azimuth'] ?? 0);
        if (!this._cone) {
            const node = document.createElement('div');
            node.className = 'vm-sv-cone';
            node.innerHTML = CONE_SVG;
            this._cone = new maplibregl.Marker({ element: node, rotationAlignment: 'map', pitchAlignment: 'map' });
        }
        this._cone.setLngLat(feature.geometry.coordinates).setRotation(azimuth).addTo(this.vm.map);
    }

    /** Pans the map when the photo location is hidden behind the sheet / panel. */
    _keepVisible(coordinates) {
        const map = this.vm.map;
        const pt = map.project(coordinates);
        const r = this.panel.getBoundingClientRect();
        const { innerWidth: w, innerHeight: h } = window;
        const dur = prefersReducedMotion() ? 0 : 300;
        const pad = this.vm.overlayPadding(0);
        if (r.width > w * 0.6) {
            if (pt.y > r.top - 48) map.panBy([0, pt.y - (pad.top + r.top) / 2], { duration: dur });
        } else if (pt.x < r.right + 40 && pt.y > r.top - 40 && pt.y < r.bottom + 40) {
            const free = w - this.vm._dock;
            map.panBy([pt.x - (r.right + free) / 2, 0], { duration: dur });
        } else if (pt.y < pad.top || pt.y > h - pad.bottom) {
            map.panBy([0, pt.y - h / 2], { duration: dur });
        }
    }

    close() {
        this._openToken++;
        this._abort?.abort();
        if (!this.panel || this.panel.hidden) return;
        this.panel.hidden = true;
        this.stage.querySelector('pnx-photo-viewer, img')?.remove();
        this._cone?.remove();
        this.current = null;
        this._syncOffset();
        for (const cb of [...this._listeners]) cb(this);
    }
}
